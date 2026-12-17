import { Writable } from 'stream';
import { omit } from 'lodash';
import chalk from 'chalk';
import type { Core } from '@strapi/types';
import { ProviderTransferError } from '../../../../../errors/providers';
import { IConfiguration, Transaction } from '../../../../../types';
import { restoreProjectSettingsRow } from '../../../../utils/project-settings-logos';
import { checkCoreStoreKey } from '../../../../transfer-policy';

const omitInvalidCreationAttributes = <T extends object>(data: T) => omit(data, ['id']);

/** What `restoreCoreStore` did not write. */
export type SkippedCoreStoreRow = { skipped: string };

const restoreCoreStore = async <T extends { value: unknown }>(strapi: Core.Strapi, values: T) => {
  const data = omitInvalidCreationAttributes(values);

  // The destination's own security settings stay; see `checkCoreStoreKey`. A key outside the
  // allowed characters is skipped too: the database could match it to a protected row.
  const { key } = data as { key?: unknown };
  if (checkCoreStoreKey(strapi, key) !== 'allowed') {
    return { skipped: String(key) } satisfies SkippedCoreStoreRow;
  }

  const row = await restoreProjectSettingsRow(
    strapi,
    data as unknown as { key: string; value: unknown }
  );

  return strapi.db.query('strapi::core-store').create({
    data: {
      ...row,
      value: JSON.stringify(row.value),
    },
  });
};

const isSkipped = (result: unknown): result is SkippedCoreStoreRow =>
  typeof result === 'object' && result !== null && 'skipped' in result;

const warnSkippedKeys = (strapi: Core.Strapi, keys: string[]) => {
  if (keys.length > 0) {
    strapi.log?.warn(
      `Data transfer did not write these core_store rows (admin security settings, or a key with characters outside A-Z a-z 0-9 _ . : @ / -): ${keys
        .map((key) => JSON.stringify(key))
        .join(', ')}`
    );
  }
};

const restoreWebhooks = async <T extends { value: unknown }>(strapi: Core.Strapi, values: T) => {
  const data = omitInvalidCreationAttributes(values);
  return strapi.db.query('strapi::webhook').create({ data });
};

export const restoreConfigs = async (strapi: Core.Strapi, config: IConfiguration) => {
  if (config.type === 'core-store') {
    return restoreCoreStore(strapi, config.value as { value: unknown });
  }

  if (config.type === 'webhook') {
    return restoreWebhooks(strapi, config.value as { value: unknown });
  }
};

export const createConfigurationWriteStream = async (
  strapi: Core.Strapi,
  transaction?: Transaction
) => {
  const skippedKeys: string[] = [];

  return new Writable({
    objectMode: true,
    final(callback) {
      warnSkippedKeys(strapi, skippedKeys);
      callback();
    },
    async write<T extends { id: number }>(
      config: IConfiguration<T>,
      _encoding: BufferEncoding,
      callback: (error?: Error | null) => void
    ) {
      await transaction?.attach(async () => {
        try {
          const result = await restoreConfigs(strapi, config);
          if (isSkipped(result)) {
            skippedKeys.push(result.skipped);
          }
        } catch (error) {
          return callback(
            new ProviderTransferError(
              `Failed to import ${chalk.yellowBright(config.type)} (${chalk.greenBright(
                config.value.id
              )}): ${error instanceof Error ? error.message : String(error)}`
            )
          );
        }
        callback();
      });
    },
  });
};
