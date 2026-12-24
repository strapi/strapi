import chalk from 'chalk';
import path from 'node:path';
import Table from 'cli-table3';
import { Command, Option } from 'commander';
import { configs, createLogger, type winston, formats } from '@strapi/logger';
import { createStrapi, compileStrapi } from '@strapi/core';
import ora from 'ora';
import { merge } from 'lodash';
import type { Core } from '@strapi/types';
import { engine as engineDataTransfer, strapi as strapiDataTransfer } from '@strapi/data-transfer';

import {
  readableBytes,
  formatElapsedAndMaybeRemainingLabel,
  TRANSFER_PROGRESS_FIELD_SEP,
  exitWith,
} from './helpers';
import { getParseListWithChoices, parseInteger, parseList, confirmMessage } from './commander';

const {
  errors: { TransferEngineInitializationError },
} = engineDataTransfer;

const exitMessageText = (process: string, error = false) => {
  const processCapitalized = process[0].toUpperCase() + process.slice(1);

  if (!error) {
    return chalk.bold(
      chalk.green(`${processCapitalized} process has been completed successfully!`)
    );
  }

  return chalk.bold(chalk.red(`${processCapitalized} process failed.`));
};

const pad = (n: number) => {
  return (n < 10 ? '0' : '') + String(n);
};

const yyyymmddHHMMSS = () => {
  const date = new Date();

  return (
    date.getFullYear() +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
};

const getDefaultExportName = () => {
  return `export_${yyyymmddHHMMSS()}`;
};

type ResultData = engineDataTransfer.ITransferResults<
  engineDataTransfer.ISourceProvider,
  engineDataTransfer.IDestinationProvider
>['engine'];

const buildTransferTable = (resultData: ResultData) => {
  if (!resultData) {
    return;
  }

  // Build pretty table
  const table = new Table({
    head: ['Type', 'Count', 'Size'].map((text) => chalk.bold.blue(text)),
  });

  let totalBytes = 0;
  let totalItems = 0;
  (Object.keys(resultData) as engineDataTransfer.TransferStage[]).forEach((stage) => {
    const item = resultData[stage];

    if (!item) {
      return;
    }

    table.push([
      { hAlign: 'left', content: chalk.bold(stage) },
      { hAlign: 'right', content: item.count },
      { hAlign: 'right', content: `${readableBytes(item.bytes, 1, 11)} ` },
    ]);
    totalBytes += item.bytes;
    totalItems += item.count;

    if (item.aggregates) {
      (Object.keys(item.aggregates) as (keyof typeof item.aggregates)[])
        .sort()
        .forEach((subkey) => {
          if (!item.aggregates) {
            return;
          }

          const subitem = item.aggregates[subkey];

          table.push([
            { hAlign: 'left', content: `-- ${chalk.bold.grey(subkey)}` },
            { hAlign: 'right', content: chalk.grey(subitem.count) },
            { hAlign: 'right', content: chalk.grey(`(${readableBytes(subitem.bytes, 1, 11)})`) },
          ]);
        });
    }
  });
  table.push([
    { hAlign: 'left', content: chalk.bold.green('Total') },
    { hAlign: 'right', content: chalk.bold.green(totalItems) },
    { hAlign: 'right', content: `${chalk.bold.green(readableBytes(totalBytes, 1, 11))} ` },
  ]);

  return table;
};

/** Media library content types — common target for `--exclude-content-types` (see issue #25008). */
const UPLOAD_CONTENT_TYPE_UIDS = ['plugin::upload.file', 'plugin::upload.folder'] as const;

const isIgnoredContentType = (type: string) =>
  strapiDataTransfer.isIgnoredOfficialTransferType(type);

const abortTransfer = async ({
  engine,
  strapi,
}: {
  engine: engineDataTransfer.TransferEngine;
  strapi: Core.Strapi;
}) => {
  try {
    await engine.abortTransfer();
    await strapi.destroy();
  } catch {
    // ignore because there's not much else we can do
    return false;
  }
  return true;
};

const setSignalHandler = async (
  handler: (...args: unknown[]) => void,
  signals = ['SIGINT', 'SIGTERM', 'SIGQUIT']
) => {
  signals.forEach((signal) => {
    // We specifically remove ALL listeners because we have to clear the one added in Strapi bootstrap that has a process.exit
    // TODO: Ideally Strapi bootstrap would not add that listener, and then this could be more flexible and add/remove only what it needs to
    process.removeAllListeners(signal);
    process.on(signal, handler);
  });
};

const createStrapiInstance = async (opts: { logLevel?: string } = {}): Promise<Core.Strapi> => {
  try {
    const appContext = await compileStrapi();
    const app = createStrapi({ ...opts, ...appContext });

    app.log.level = opts.logLevel || 'error';
    return await app.load();
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ECONNREFUSED') {
      throw new Error('Process failed. Check the database connection with your Strapi project.');
    }

    throw error;
  }
};

const transferDataTypes = Object.keys(engineDataTransfer.TransferGroupPresets);

const MEDIA_LIBRARY_PRESET = 'media-library';

const TRANSFER_FILTER_PRESET_DESCRIPTIONS: Record<
  engineDataTransfer.TransferFilterPreset | typeof MEDIA_LIBRARY_PRESET,
  string
> = {
  content: 'entities and links (incl. media library DB records)',
  files: 'upload binaries in public/uploads (not media library DB records)',
  config: 'core store and webhooks',
  [MEDIA_LIBRARY_PRESET]:
    'upload binaries and media library DB records (files + plugin::upload.file, plugin::upload.folder)',
};

const transferExcludePresetChoices = [...transferDataTypes, MEDIA_LIBRARY_PRESET];

const formatTransferPresetHelp = (types: string[]) =>
  types
    .map(
      (type) =>
        `${type} (${
          TRANSFER_FILTER_PRESET_DESCRIPTIONS[
            type as keyof typeof TRANSFER_FILTER_PRESET_DESCRIPTIONS
          ]
        })`
    )
    .join('; ');

const transferExcludePresetsHelp = formatTransferPresetHelp(transferExcludePresetChoices);
const transferOnlyPresetsHelp = formatTransferPresetHelp(transferDataTypes);

const throttleOption = new Option(
  '--throttle <delay after each entity>',
  `Add a delay in milliseconds between each transferred entity`
)
  .argParser(parseInteger)
  .hideHelp(); // This option is not publicly documented

const excludeOption = new Option(
  '--exclude <comma-separated data types>',
  `Exclude data: ${transferExcludePresetsHelp}`
).argParser(getParseListWithChoices(transferExcludePresetChoices, 'Invalid options for "exclude"'));

const onlyOption = new Option(
  '--only <command-separated data types>',
  `Include only these types (plus schemas): ${transferOnlyPresetsHelp}`
).argParser(getParseListWithChoices(transferDataTypes, 'Invalid options for "only"'));

const excludeContentTypesOption = new Option(
  '--exclude-content-types <comma-separated UIDs>',
  `Exclude content types from entities and links (e.g. ${UPLOAD_CONTENT_TYPE_UIDS.join(
    ','
  )} to omit the media library; or use --exclude media-library to skip binaries and upload records — see issue #25008)`
).argParser(parseList);

const onlyContentTypesOption = new Option(
  '--only-content-types <comma-separated UIDs>',
  'Transfer only these content types in entities and links (e.g. api::article.article)'
).argParser(parseList);

type ContentTypeTransferOptions = {
  excludeContentTypes?: string[];
  onlyContentTypes?: string[];
};

type TransferExcludePreset = engineDataTransfer.TransferFilterPreset | typeof MEDIA_LIBRARY_PRESET;

type TransferCliFilterOptions = Partial<
  Omit<engineDataTransfer.ITransferEngineOptions, 'exclude' | 'only'>
> & {
  exclude?: TransferExcludePreset[];
  only?: engineDataTransfer.TransferFilterPreset[];
} & ContentTypeTransferOptions & {
    /** Set when the files stage is auto-skipped because upload types are out of scope. */
    filesAutoExcluded?: boolean;
  };

const validateExcludeOnly = (command: Command) => {
  const { exclude, only } = command.opts();
  if (!only || !exclude) {
    return;
  }

  const choicesInBoth = only.filter((n: string) => {
    return exclude.indexOf(n) !== -1;
  });
  if (choicesInBoth.length > 0) {
    exitWith(
      1,
      `Data types may not be used in both "exclude" and "only" in the same command. Found in both: ${choicesInBoth.join(
        ','
      )}`
    );
  }
};

const validateContentTypeTransferOptions = (command: Command) => {
  const { excludeContentTypes, onlyContentTypes } = command.opts();

  if (!excludeContentTypes?.length || !onlyContentTypes?.length) {
    return;
  }

  const overlap = excludeContentTypes.filter((uid: string) => onlyContentTypes.includes(uid));
  if (overlap.length > 0) {
    exitWith(
      1,
      `Content types may not be used in both "--exclude-content-types" and "--only-content-types". Found in both: ${overlap.join(
        ','
      )}`
    );
  }
};

const assertKnownContentTypes = (uids: string[], strapi: Core.Strapi, flag: string) => {
  const known = new Set(Object.keys(strapi.contentTypes));
  const unknown = uids.filter((uid) => !known.has(uid));

  if (unknown.length > 0) {
    exitWith(1, `Unknown content type(s) for ${flag}: ${unknown.join(', ')}`);
  }
};

const validateContentTypeTransferOptionsForStrapi = (
  opts: ContentTypeTransferOptions,
  strapi: Core.Strapi
) => {
  if (opts.excludeContentTypes?.length) {
    assertKnownContentTypes(opts.excludeContentTypes, strapi, '--exclude-content-types');
  }

  if (opts.onlyContentTypes?.length) {
    assertKnownContentTypes(opts.onlyContentTypes, strapi, '--only-content-types');
  }
};

const shouldIncludeContentTypeInTransfer = (
  uid: string,
  opts: TransferCliFilterOptions
): boolean => {
  if (isIgnoredContentType(uid)) {
    return false;
  }

  if (opts.excludeContentTypes?.includes(uid)) {
    return false;
  }

  if (opts.onlyContentTypes?.length) {
    return opts.onlyContentTypes.includes(uid);
  }

  return true;
};

const createEntityFilter = (opts: TransferCliFilterOptions) => {
  return (entity: { type: string }) => shouldIncludeContentTypeInTransfer(entity.type, opts);
};

const createLinkFilter = (opts: TransferCliFilterOptions) => {
  return (link: { left: { type: string }; right: { type: string } }) =>
    shouldIncludeContentTypeInTransfer(link.left.type, opts) &&
    shouldIncludeContentTypeInTransfer(link.right.type, opts);
};

const buildTransferTransforms = (opts: TransferCliFilterOptions) => ({
  links: [{ filter: createLinkFilter(opts) }],
  entities: [{ filter: createEntityFilter(opts) }],
});

const errorColors = {
  fatal: chalk.red,
  error: chalk.red,
  silly: chalk.yellow,
} as const;

const formatDiagnostic = (
  operation: string,
  verbose?: boolean
): Parameters<engineDataTransfer.TransferEngine['diagnostics']['onDiagnostic']>[0] => {
  let logger: undefined | winston.Logger;
  let logFileBasename: string | undefined;

  const getLogger = () => {
    if (!logger) {
      logFileBasename = `${operation}_${Date.now()}.log`;
      const absoluteLogPath = path.resolve(process.cwd(), logFileBasename);

      logger = createLogger(
        configs.createOutputFileConfiguration(
          logFileBasename,
          {
            level: 'info',
            format: formats?.detailedLogs,
          },
          {
            consoleLevel: verbose ? 'info' : 'warn',
          }
        )
      );

      logger.info(
        `[${operation}] Diagnostic log file: ${absoluteLogPath} (info-level messages are written here even without --verbose)`
      );
    }
    return logger;
  };

  return ({ details, kind }) => {
    try {
      if (kind === 'error') {
        const { message, severity = 'fatal' } = details;

        const colorizeError = errorColors[severity];
        const errorMessage = colorizeError(`[${severity.toUpperCase()}] ${message}`);

        getLogger().error(errorMessage);
      }
      if (kind === 'info') {
        const { message, params, origin } = details;

        const msg = `[${origin ?? 'transfer'}] ${message}\n${
          params ? JSON.stringify(params, null, 2) : ''
        }`;

        getLogger().info(msg);
      }
      if (kind === 'warning') {
        const { origin, message } = details;

        getLogger().warn(`(${origin ?? 'transfer'}) ${message}`);
      }
    } catch (err) {
      getLogger().error(err);
    }
  };
};

type Loaders = {
  [key in engineDataTransfer.TransferStage]: ora.Ora;
};

type Data = {
  [key in engineDataTransfer.TransferStage]?: {
    startTime?: number;
    endTime?: number;
    bytes?: number;
    count?: number;
    totalBytes?: number;
    totalCount?: number;
  };
};

/** Stages where throughput is dominated by DB work; items/s is more meaningful than JSON byte rate. */
const STAGES_WITH_ITEM_THROUGHPUT = new Set<engineDataTransfer.TransferStage>([
  'entities',
  'links',
]);

const MAX_ETA_MS = 86_400_000;

/**
 * Linear ETA from completed amount vs total, using average rate so far (done / elapsedMs).
 * Returns null when progress or totals are not usable yet.
 */
const estimateEtaMs = (elapsedMs: number, done: number, total: number): number | null => {
  if (elapsedMs < 500 || done <= 0 || total <= 0 || done >= total) {
    return null;
  }
  const ratePerMs = done / elapsedMs;
  const remaining = total - done;
  const etaMs = remaining / ratePerMs;
  if (!Number.isFinite(etaMs) || etaMs <= 0 || etaMs >= MAX_ETA_MS) {
    return null;
  }
  return etaMs;
};

const loadersFactory = (defaultLoaders: Loaders = {} as Loaders) => {
  const loaders = defaultLoaders;
  const updateLoader = (stage: engineDataTransfer.TransferStage, data: Data) => {
    if (!(stage in loaders)) {
      createLoader(stage);
    }

    const stageData = data[stage];
    const elapsedTime = stageData?.startTime
      ? (stageData?.endTime || Date.now()) - stageData.startTime
      : 0;
    const bytes = stageData?.bytes ?? 0;
    const count = stageData?.count ?? 0;
    const totalBytes = stageData?.totalBytes;
    const totalCount = stageData?.totalCount;

    const countLabel =
      totalCount != null && totalCount > 0 ? `${count} / ${totalCount}` : String(count);
    const sizeCompact =
      totalBytes != null && totalBytes > 0
        ? `${readableBytes(bytes)} / ${readableBytes(totalBytes)}`
        : readableBytes(bytes);

    const parts: string[] = [`${stage}: ${countLabel} transferred`, sizeCompact];

    if (elapsedTime > 0 && !stageData?.endTime) {
      if (STAGES_WITH_ITEM_THROUGHPUT.has(stage)) {
        const itemsPerSec = (count * 1000) / elapsedTime;
        parts.push(`${itemsPerSec.toFixed(1)} items/s`);
      } else {
        parts.push(`${readableBytes((bytes * 1000) / elapsedTime)}/s`);
      }
    }

    let etaMs: number | null = null;
    if (!stageData?.endTime) {
      if (STAGES_WITH_ITEM_THROUGHPUT.has(stage) && totalCount != null) {
        etaMs = estimateEtaMs(elapsedTime, count, totalCount);
      } else if (totalBytes != null) {
        etaMs = estimateEtaMs(elapsedTime, bytes, totalBytes);
      }
    }
    parts.push(formatElapsedAndMaybeRemainingLabel(elapsedTime ?? 0, etaMs));

    loaders[stage].text = parts.join(TRANSFER_PROGRESS_FIELD_SEP);

    return loaders[stage];
  };

  const createLoader = (stage: engineDataTransfer.TransferStage) => {
    Object.assign(loaders, { [stage]: ora() });
    return loaders[stage];
  };

  const getLoader = (stage: engineDataTransfer.TransferStage) => {
    return loaders[stage];
  };

  return {
    updateLoader,
    createLoader,
    getLoader,
  };
};

/**
 * Get the telemetry data to be sent for a didDEITSProcess* event from an initialized transfer engine object
 */
const getTransferTelemetryPayload = (engine: engineDataTransfer.TransferEngine) => {
  return {
    eventProperties: {
      source: engine?.sourceProvider?.name,
      destination: engine?.destinationProvider?.name,
    },
  };
};

/**
 * Get a transfer engine schema diff handler that confirms with the user before bypassing a schema check
 */
const getDiffHandler = (
  engine: engineDataTransfer.TransferEngine,
  {
    force,
    action,
  }: {
    force?: boolean;
    action: string;
  }
) => {
  return async (
    context: engineDataTransfer.SchemaDiffHandlerContext,
    next: (ctx: engineDataTransfer.SchemaDiffHandlerContext) => void
  ) => {
    // if we abort here, we need to actually exit the process because of conflict with inquirer prompt
    setSignalHandler(async () => {
      await abortTransfer({ engine, strapi: strapi as Core.Strapi });
      exitWith(1, exitMessageText(action, true));
    });

    let workflowsStatus;
    const source = 'Schema Integrity';

    Object.entries(context.diffs).forEach(([uid, diffs]) => {
      for (const diff of diffs) {
        const path = [uid].concat(diff.path).join('.');
        const endPath = diff.path[diff.path.length - 1];

        // Catch known features
        if (
          uid === 'plugin::review-workflows.workflow' ||
          uid === 'plugin::review-workflows.workflow-stage' ||
          endPath?.startsWith('strapi_stage') ||
          endPath?.startsWith('strapi_assignee')
        ) {
          workflowsStatus = diff.kind;
        }
        // handle generic cases
        else if (diff.kind === 'added') {
          engine.reportWarning(chalk.red(`${chalk.bold(path)} does not exist on source`), source);
        } else if (diff.kind === 'deleted') {
          engine.reportWarning(
            chalk.red(`${chalk.bold(path)} does not exist on destination`),
            source
          );
        } else if (diff.kind === 'modified') {
          engine.reportWarning(chalk.red(`${chalk.bold(path)} has a different data type`), source);
        }
      }
    });

    // output the known feature warnings
    if (workflowsStatus === 'added') {
      engine.reportWarning(chalk.red(`Review workflows feature does not exist on source`), source);
    } else if (workflowsStatus === 'deleted') {
      engine.reportWarning(
        chalk.red(`Review workflows feature does not exist on destination`),
        source
      );
    } else if (workflowsStatus === 'modified') {
      engine.panic(
        new TransferEngineInitializationError('Unresolved differences in schema [review workflows]')
      );
    }

    const confirmed = await confirmMessage(
      'There are differences in schema between the source and destination, and the data listed above will be lost. Are you sure you want to continue?',
      {
        force,
      }
    );

    // reset handler back to normal
    setSignalHandler(() => abortTransfer({ engine, strapi: strapi as Core.Strapi }));

    if (confirmed) {
      context.ignoredDiffs = merge({}, context.diffs, context.ignoredDiffs);
    }

    return next(context);
  };
};

const getAssetsBackupHandler = (
  engine: engineDataTransfer.TransferEngine,
  {
    force,
    action,
  }: {
    force?: boolean;
    action: string;
  }
) => {
  return async (
    context: engineDataTransfer.ErrorHandlerContext,
    next: (ctx: engineDataTransfer.ErrorHandlerContext) => void
  ) => {
    // if we abort here, we need to actually exit the process because of conflict with inquirer prompt
    setSignalHandler(async () => {
      await abortTransfer({ engine, strapi: strapi as Core.Strapi });
      exitWith(1, exitMessageText(action, true));
    });

    console.warn(
      'The backup for the assets could not be created inside the public directory. Ensure Strapi has write permissions on the public directory.'
    );
    const confirmed = await confirmMessage(
      'Do you want to continue without backing up your public/uploads files?',
      {
        force,
      }
    );

    if (confirmed) {
      context.ignore = true;
    }

    // reset handler back to normal
    setSignalHandler(() => abortTransfer({ engine, strapi: strapi as Core.Strapi }));
    return next(context);
  };
};

const shouldSkipStage = (
  opts: Pick<TransferCliFilterOptions, 'exclude' | 'only'>,
  dataKind: engineDataTransfer.TransferFilterPreset
) => {
  if (opts.exclude?.includes(dataKind)) {
    return true;
  }
  if (opts.only) {
    return !opts.only.includes(dataKind);
  }

  return false;
};

const areUploadContentTypesInTransferScope = (opts: TransferCliFilterOptions): boolean =>
  UPLOAD_CONTENT_TYPE_UIDS.every((uid) => shouldIncludeContentTypeInTransfer(uid, opts));

const areAllUploadContentTypesOutOfTransferScope = (opts: TransferCliFilterOptions): boolean =>
  UPLOAD_CONTENT_TYPE_UIDS.every((uid) => !shouldIncludeContentTypeInTransfer(uid, opts));

const isContentStageActive = (opts: TransferCliFilterOptions): boolean =>
  !shouldSkipStage(opts, 'content');

const expandMediaLibraryPreset = (opts: TransferCliFilterOptions) => {
  if (!opts.exclude?.includes(MEDIA_LIBRARY_PRESET)) {
    return;
  }

  const exclude = opts.exclude.filter(
    (item) => item !== MEDIA_LIBRARY_PRESET
  ) as engineDataTransfer.TransferFilterPreset[];

  opts.exclude = exclude;

  if (!opts.exclude.includes('files')) {
    opts.exclude.push('files');
  }

  const excludeContentTypes = new Set(opts.excludeContentTypes ?? []);
  for (const uid of UPLOAD_CONTENT_TYPE_UIDS) {
    excludeContentTypes.add(uid);
  }
  opts.excludeContentTypes = [...excludeContentTypes];
};

const autoExcludeFilesWhenUploadTypesOutOfScope = (opts: TransferCliFilterOptions) => {
  if (
    opts.filesAutoExcluded ||
    !isContentStageActive(opts) ||
    opts.only?.includes('files') ||
    shouldSkipStage(opts, 'files') ||
    !areAllUploadContentTypesOutOfTransferScope(opts)
  ) {
    return;
  }

  opts.exclude = [...(opts.exclude ?? []), 'files'] as engineDataTransfer.TransferFilterPreset[];
  opts.filesAutoExcluded = true;
};

const normalizeTransferFilterOptions = (opts: TransferCliFilterOptions) => {
  expandMediaLibraryPreset(opts);
  autoExcludeFilesWhenUploadTypesOutOfScope(opts);
  return opts;
};

const normalizeTransferFilterOptionsHook = (command: Command) => {
  normalizeTransferFilterOptions(command.opts() as TransferCliFilterOptions);
};

const TRANSFER_STAGE_PRESETS = ['content', 'files', 'config'] as const;

const logTransferFilterSummary = (opts: Partial<TransferCliFilterOptions>) => {
  const { exclude, only, excludeContentTypes, onlyContentTypes } = opts;
  if (
    !exclude?.length &&
    !only?.length &&
    !excludeContentTypes?.length &&
    !onlyContentTypes?.length
  ) {
    return;
  }

  const parts: string[] = [];
  if (exclude?.length) {
    parts.push(`excluding ${exclude.join(', ')}`);
  }
  if (only?.length) {
    parts.push(`only ${only.join(', ')}`);
  }

  if (parts.length) {
    console.log(chalk.dim(`Transfer filters: ${parts.join('; ')}.`));
  }

  // When `--only` omits stages, say so — destination data for those stages is preserved.
  if (only?.length) {
    const omittedStages = TRANSFER_STAGE_PRESETS.filter((stage) => !only.includes(stage));
    if (omittedStages.length) {
      console.log(
        chalk.dim(
          `Stages not transferred (destination data preserved): ${omittedStages.join(', ')}.`
        )
      );
    }
  }

  const contentTypeParts: string[] = [];
  if (excludeContentTypes?.length) {
    contentTypeParts.push(`excluding ${excludeContentTypes.join(', ')}`);
  }
  if (onlyContentTypes?.length) {
    contentTypeParts.push(`only ${onlyContentTypes.join(', ')}`);
  }

  if (contentTypeParts.length) {
    console.log(chalk.dim(`Content type filters: ${contentTypeParts.join('; ')}.`));
  }

  if (opts.filesAutoExcluded) {
    console.log(
      chalk.dim(
        'Skipping files stage: upload content types are not in transfer scope (plugin::upload.file, plugin::upload.folder).'
      )
    );
  }

  if (
    shouldSkipStage(opts, 'files') &&
    !shouldSkipStage(opts, 'content') &&
    areUploadContentTypesInTransferScope(opts) &&
    !opts.filesAutoExcluded
  ) {
    console.log(
      chalk.dim(
        'Note: Media library records (plugin::upload.file, plugin::upload.folder) are still transferred with the rest of your content (the entities stage). Sync upload binaries separately (e.g. rsync public/uploads).'
      )
    );
  }
};

type RestoreConfig = NonNullable<
  strapiDataTransfer.providers.ILocalStrapiDestinationProviderOptions['restore']
>;

// Based on exclude/only from options, create the restore object to match
const parseRestoreFromOptions = (opts: TransferCliFilterOptions, strapi: Core.Strapi) => {
  const entitiesOptions: RestoreConfig['entities'] = {
    // `exclude` wins over `include` in the restore strategy, so listing the protected admin
    // content types and internal models here keeps every branch below from deleting them.
    // Internal models are not in strapi.contentTypes and are never streamed, so without this
    // a restore would clear them (for example admin MFA factors and recovery codes).
    exclude: [
      ...new Set([
        ...Object.keys(strapi.contentTypes).filter(isIgnoredContentType),
        ...strapiDataTransfer.getProtectedTransferUIDs(strapi),
        ...strapiDataTransfer.getIgnoredOfficialTransferTypes(),
        ...(opts.excludeContentTypes ?? []),
      ]),
    ],
    include: undefined,
  };

  const contentInScope = !(
    (opts.only && !opts.only.includes('content')) ||
    opts.exclude?.includes('content')
  );

  if (!contentInScope) {
    // Nothing from the entities stage is transferred; do not delete any records beforehand.
    entitiesOptions.include = [];
  } else if (opts.onlyContentTypes?.length) {
    // Only wipe content types that are being replaced by this transfer.
    entitiesOptions.include = opts.onlyContentTypes;
  } else if (shouldSkipStage(opts, 'config')) {
    // When config is excluded, scope pre-transfer deletion to user content types only.
    // Internal models (e.g. strapi::core-store) must not be wiped via the entities path.
    entitiesOptions.include = Object.keys(strapi.contentTypes).filter(
      (uid) => !isIgnoredContentType(uid) && !opts.excludeContentTypes?.includes(uid)
    );
  }

  const restoreConfig: strapiDataTransfer.providers.ILocalStrapiDestinationProviderOptions['restore'] =
    {
      entities: entitiesOptions,
      assets: !shouldSkipStage(opts, 'files'),
      configuration: {
        webhook: !shouldSkipStage(opts, 'config'),
        coreStore: !shouldSkipStage(opts, 'config'),
      },
    };

  return restoreConfig;
};

export {
  loadersFactory,
  buildTransferTable,
  getDefaultExportName,
  getTransferTelemetryPayload,
  isIgnoredContentType,
  createStrapiInstance,
  excludeOption,
  excludeContentTypesOption,
  onlyContentTypesOption,
  exitMessageText,
  onlyOption,
  throttleOption,
  validateExcludeOnly,
  validateContentTypeTransferOptions,
  validateContentTypeTransferOptionsForStrapi,
  normalizeTransferFilterOptions,
  normalizeTransferFilterOptionsHook,
  areUploadContentTypesInTransferScope,
  areAllUploadContentTypesOutOfTransferScope,
  buildTransferTransforms,
  createEntityFilter,
  createLinkFilter,
  formatDiagnostic,
  abortTransfer,
  setSignalHandler,
  getDiffHandler,
  getAssetsBackupHandler,
  shouldSkipStage,
  parseRestoreFromOptions,
  UPLOAD_CONTENT_TYPE_UIDS,
  logTransferFilterSummary,
};

export type { ContentTypeTransferOptions, TransferCliFilterOptions };
