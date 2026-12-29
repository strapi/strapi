import { async, contentTypes as contentTypesUtils, errors } from '@strapi/utils';

import type { Core, Data, Modules, Schema, UID } from '@strapi/types';

import { ACTIONS, FILE_MODEL_UID, FOLDER_MODEL_UID } from '../../constants';
import { getService } from '../../utils';
import { buildReferencesPage } from './build-references-page';
import { buildUsageCounts } from './build-usage-counts';
import type { BuildUsageCountsOptions } from './build-usage-counts';
import type { BuildReferencesPageOptions, ReferencingVersion } from './build-references-page';

const BATCH_SIZE = 500;

/**
 * The steps of a request (per content type, schema or component) run one at a time, and only
 * this many id batches run at once inside each step, so a request never holds more than this
 * many connections of the pool, however widely the asset is used.
 */
const BATCH_CONCURRENCY = 2;

/**
 * A row (entry or component instance) that references the asset `fileId`, and how: `path` is the
 * attribute holding it, from this row (`cover`, `seo.image`, or `sections` for a dynamic zone)
 */
type Owner = {
  uid: UID.Schema;
  id: Data.ID;
  path: string;
  requiredField: boolean;
  fileId: Data.ID;
};

type FindUsageCountsOptions = {
  fileIds: Data.ID[];
  folderIds: Data.ID[];
  userAbility: UserAbility;
};

/**
 * The ability of the admin user, which the Content Manager permission checker takes. Without
 * strict types it stays `unknown`, as on develop (as in `find-entity-and-check-permissions.ts`).
 */
type UserAbility = Core.IsStrict extends true
  ? Modules.MCP.McpHandlerContext['userAbility']
  : unknown;

type FindReferencesPageOptions = Pick<
  BuildReferencesPageOptions,
  'status' | 'search' | 'page' | 'pageSize'
> & { userAbility: UserAbility };

/**
 * Whether the main field can be shown as a title: a scalar attribute that the Content Manager
 * shows, so not a password nor a field hidden from the admin. Its value isn't even selected
 * otherwise.
 */
const isDisplayableMainField = (model: Schema.ContentType, mainField: string) => {
  const attribute = model.attributes[mainField];
  // The admin settings of the schema.json, which `@strapi/types` doesn't declare
  const { config } = model as { config?: { attributes?: Record<string, { hidden?: boolean }> } };

  return (
    contentTypesUtils.isScalarAttribute(attribute) === true &&
    attribute.type !== 'password' &&
    config?.attributes?.[mainField]?.hidden !== true
  );
};

const addTo = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
  const values = map.get(key);

  if (values) {
    values.push(value);
  } else {
    map.set(key, [value]);
  }
};

/**
 * Splits `ids` into batches. Ids are bound as query parameters, so each batch stays well below the
 * bind parameter limit of every supported database.
 */
const toBatches = <T>(ids: T[]): T[][] => {
  const batches: T[][] = [];

  for (let start = 0; start < ids.length; start += BATCH_SIZE) {
    batches.push(ids.slice(start, start + BATCH_SIZE));
  }

  return batches;
};

/** Runs `find` on batches of `ids` and concatenates the results */
const findInBatches = async <T, R>(ids: T[], find: (batch: T[]) => PromiseLike<R[]>) => {
  const results: R[][] = await async.map(toBatches(ids), find, {
    concurrency: BATCH_CONCURRENCY,
  });

  return results.flat();
};

/** The ids that none of the rows has */
const findUnknownIds = (ids: Data.ID[], rows: { id: Data.ID }[]) => {
  const found = new Set(rows.map((row) => String(row.id)));

  return ids.filter((id) => !found.has(String(id)));
};

/** The files of a folder and of all its subfolders, like the folder service deletes them */
const inFolder = (path: string) => ({
  $or: [{ folderPath: { $eq: path } }, { folderPath: { $startsWith: `${path}/` } }],
});

// Main fields are scalar attributes, which the database layer returns as strings, numbers or
// booleans
const toTitle = (value: unknown) =>
  (typeof value === 'string' && value !== '') ||
  typeof value === 'number' ||
  typeof value === 'boolean'
    ? String(value)
    : null;

const createAssetReferencesService = ({ strapi }: { strapi: Core.Strapi }) => {
  const isRequiredMedia = (uid: UID.Schema, field: string) => {
    const attribute = strapi.getModel(uid)?.attributes[field];

    return attribute?.type === 'media' && attribute.required === true;
  };

  /**
   * The rows of the join table of the file `related` relation for the given files: one per
   * entry or component instance and media attribute referencing them.
   */
  const findDirectOwners = async (fileIds: Data.ID[]): Promise<Owner[]> => {
    const { related } = strapi.db.metadata.get(FILE_MODEL_UID).attributes;

    if (!('joinTable' in related) || !related.joinTable || !('morphColumn' in related.joinTable)) {
      // A broken schema, not a bad request: answered as a server error
      throw new Error('The related attribute of the file model has no morph join table');
    }

    const { name: tableName, joinColumn, morphColumn } = related.joinTable;
    const idColumn = morphColumn.idColumn.name;
    const typeColumn = morphColumn.typeColumn.name;
    const fieldColumn = strapi.db.metadata.identifiers.FIELD_COLUMN;

    const rows = await findInBatches<Data.ID, Record<string, any>>([...new Set(fileIds)], (batch) =>
      strapi.db
        .getConnection(tableName)
        .select(idColumn, typeColumn, fieldColumn, joinColumn.name)
        .whereIn(joinColumn.name, batch)
    );

    // A morph type column holds any model uid, so it is only trusted once the model exists
    return rows
      .filter(
        (row) =>
          strapi.contentTypes[row[typeColumn] as UID.ContentType] ||
          strapi.components[row[typeColumn] as UID.Component]
      )
      .map((row) => {
        const uid = row[typeColumn] as UID.Schema;

        return {
          uid,
          id: row[idColumn],
          path: row[fieldColumn],
          requiredField: isRequiredMedia(uid, row[fieldColumn]),
          fileId: row[joinColumn.name],
        };
      });
  };

  /**
   * The parent (entry or component instance) of each of the given instances of a component, and
   * the attribute of the parent holding it, found in the `*_cmps` join tables of the schemas that
   * can embed the component.
   * Instances without a parent, such as component rows left behind by a deleted entry, are not
   * in the map.
   */
  const findComponentParents = async (componentUid: UID.Component, componentIds: Data.ID[]) => {
    const { identifiers } = strapi.db.metadata;
    const typeColumn = identifiers.getNameFromTokens([
      { name: 'component_type', compressible: false },
    ]);

    const candidates: (Schema.ContentType | Schema.Component)[] = [
      ...Object.values(strapi.contentTypes),
      ...Object.values(strapi.components),
    ];

    const embeddingSchemas = candidates
      .map((parent) => ({
        parent,
        fields: Object.entries(parent.attributes)
          .filter(
            ([, attribute]) =>
              (attribute.type === 'component' && attribute.component === componentUid) ||
              (attribute.type === 'dynamiczone' && attribute.components.includes(componentUid))
          )
          .map(([name]) => name),
      }))
      .filter(({ fields }) => fields.length > 0);

    const parents = new Map<string, { uid: UID.Schema; id: Data.ID; field: string }>();

    // One schema at a time, so that the ids found in a schema are skipped in the next ones
    await async.map(
      embeddingSchemas,
      async ({ parent, fields }: (typeof embeddingSchemas)[number]) => {
        // Component and dynamic zone attributes of a schema share the same join table
        const attribute = strapi.db.metadata.get(parent.uid).attributes[fields[0]];

        // Like the walk-up of the document service: no join table, no component to find there
        if (!('joinTable' in attribute) || !attribute.joinTable) return;

        const { joinTable } = attribute;
        const entityColumn = joinTable.joinColumn.name;
        // A component attribute links its components as a relation, a dynamic zone as a morph
        const componentColumn =
          'inverseJoinColumn' in joinTable
            ? joinTable.inverseJoinColumn.name
            : joinTable.morphColumn.idColumn.name;

        // An instance has a single parent, so the ids found in a previous schema are not looked up
        // again, and a schema is not queried at all once every parent is found
        const pendingIds = componentIds.filter((id) => !parents.has(String(id)));

        const rows = await findInBatches<Data.ID, Record<string, any>>(pendingIds, (batch) =>
          strapi.db
            .getConnection(joinTable.name)
            .select(entityColumn, componentColumn, identifiers.FIELD_COLUMN)
            .where(typeColumn, componentUid)
            .whereIn(identifiers.FIELD_COLUMN, fields)
            .whereIn(componentColumn, batch)
        );

        for (const row of rows) {
          parents.set(String(row[componentColumn]), {
            uid: parent.uid,
            id: row[entityColumn],
            field: row[identifiers.FIELD_COLUMN],
          });
        }
      },
      { concurrency: 1 }
    );

    return parents;
  };

  /** Replaces the given instances of a component by their parent, extending their path */
  const liftToParents = async (componentUid: UID.Component, instances: Owner[]) => {
    const parents = await findComponentParents(componentUid, [
      ...new Set(instances.map((owner) => owner.id)),
    ]);

    return instances.flatMap((owner): Owner[] => {
      const parent = parents.get(String(owner.id));

      if (!parent) return [];

      // Field permissions treat a dynamic zone as a whole, but go down into components
      const isDynamicZone =
        strapi.getModel(parent.uid)?.attributes[parent.field]?.type === 'dynamiczone';

      return [
        {
          uid: parent.uid,
          id: parent.id,
          path: isDynamicZone ? parent.field : `${parent.field}.${owner.path}`,
          requiredField: owner.requiredField,
          fileId: owner.fileId,
        },
      ];
    });
  };

  /**
   * Replaces each component instance by the entry that owns it, one nesting level per call, so
   * the number of queries depends on the depth of the schemas, not on the number of references.
   */
  const resolveEntryOwners = async (owners: Owner[]): Promise<Owner[]> => {
    const entries: Owner[] = [];
    const components = new Map<UID.Component, Owner[]>();

    for (const owner of owners) {
      if (strapi.components[owner.uid as UID.Component]) {
        addTo(components, owner.uid as UID.Component, owner);
      } else {
        entries.push(owner);
      }
    }

    if (components.size === 0) return entries;

    const lifted: Owner[][] = await async.map(
      [...components],
      ([uid, instances]: [UID.Component, Owner[]]) => liftToParents(uid, instances),
      { concurrency: 1 } // one component type at a time, see BATCH_CONCURRENCY
    );

    return [...entries, ...(await resolveEntryOwners(lifted.flat()))];
  };

  /**
   * Reads the Content Manager main field of a content type, once per request: the versions and
   * the permission check both need it
   */
  const createMainFieldReader = () => {
    const mainFields = new Map<UID.ContentType, string>();

    return async (uid: UID.ContentType): Promise<string> => {
      const known = mainFields.get(uid);

      if (known !== undefined) return known;

      const { settings } = await strapi
        .plugin('content-manager')
        .service('content-types')
        .findConfiguration({ uid });

      mainFields.set(uid, settings.mainField);

      return settings.mainField;
    };
  };

  const findEntryVersions = async (
    uid: UID.ContentType,
    owners: Owner[],
    mainField: string
  ): Promise<ReferencingVersion[]> => {
    const model = strapi.contentTypes[uid];
    const isLocalized = strapi.localization.isLocalizedContentType(model);
    const hasDraftAndPublish = contentTypesUtils.hasDraftAndPublish(model);

    const hasTitle = isDisplayableMainField(model, mainField);

    // entry id -> path -> whether one of the references through this path is required
    const fieldsByEntry = new Map<string, Map<string, boolean>>();
    // entry id -> the files it references, keyed by their string id
    const filesByEntry = new Map<string, Map<string, Data.ID>>();

    for (const owner of owners) {
      const fields = fieldsByEntry.get(String(owner.id)) ?? new Map<string, boolean>();
      fields.set(owner.path, Boolean(fields.get(owner.path)) || owner.requiredField);
      fieldsByEntry.set(String(owner.id), fields);

      const entryFiles = filesByEntry.get(String(owner.id)) ?? new Map<string, Data.ID>();
      entryFiles.set(String(owner.fileId), owner.fileId);
      filesByEntry.set(String(owner.id), entryFiles);
    }

    const select = [
      ...new Set([
        'id',
        'documentId',
        'publishedAt',
        'updatedAt',
        ...(isLocalized ? ['locale'] : []),
        ...(hasTitle ? [mainField] : []),
      ]),
    ];

    const rows: any[] = await findInBatches([...fieldsByEntry.keys()], (batch) =>
      strapi.db.query(uid).findMany({ select, where: { id: { $in: batch } } })
    );

    const isPublished = (row: any) => !hasDraftAndPublish || row.publishedAt !== null;
    const localeKey = (documentId: Data.DocumentID, locale: string | null) =>
      `${documentId}:${locale}`;

    // A draft is `modified` rather than `draft` when its locale has a published version, even one
    // that does not reference the asset
    const draftDocumentIds = [
      ...new Set(rows.filter((row) => !isPublished(row)).map((row) => row.documentId)),
    ];
    const publishedRows = await findInBatches(draftDocumentIds, (batch) =>
      strapi.db.query(uid).findMany({
        select: ['documentId', ...(isLocalized ? ['locale'] : [])],
        where: { documentId: { $in: batch }, publishedAt: { $notNull: true } },
      })
    );
    const publishedLocales = new Set(
      publishedRows.map((row) => localeKey(row.documentId, isLocalized ? row.locale : null))
    );

    return rows.map((row) => {
      const locale = isLocalized ? row.locale : null;
      const fields = [...(fieldsByEntry.get(String(row.id)) ?? [])].map(
        ([path, requiredField]) => ({ path, requiredField })
      );

      return {
        contentTypeUid: uid,
        id: row.id,
        documentId: row.documentId,
        locale,
        isPublished: isPublished(row),
        localeHasPublishedVersion:
          isPublished(row) || publishedLocales.has(localeKey(row.documentId, locale)),
        updatedAt: row.updatedAt,
        title: hasTitle ? toTitle(row[mainField]) : null,
        requiredField: fields.some((field) => field.requiredField),
        fields,
        fileIds: [...(filesByEntry.get(String(row.id))?.values() ?? [])],
      };
    });
  };

  /**
   * Which of the versions of a content type the user can read, and which of its fields, the way the
   * Content Manager decides it: the read permission conditions (including the i18n locales) are
   * applied in the database, and fields are checked like the relations of the edit view do it.
   */
  const findReadAccess = async (
    uid: UID.ContentType,
    versions: ReferencingVersion[],
    userAbility: UserAbility,
    mainField: string
  ): Promise<{
    readableIds: Set<string> | 'all';
    canShowTitle: boolean;
    canReadField: (path: string) => boolean;
  }> => {
    const permissionChecker = strapi
      .plugin('content-manager')
      .service('permission-checker')
      .create({ userAbility, model: uid });

    if (permissionChecker.cannot.read()) {
      return { readableIds: new Set(), canShowTitle: false, canReadField: () => false };
    }

    const readableFields = new Map<string, boolean>();
    const canReadField = (path: string) => {
      if (!readableFields.has(path)) {
        readableFields.set(path, permissionChecker.can.read(null, path));
      }

      return readableFields.get(path) === true;
    };

    const canShowTitle =
      isDisplayableMainField(strapi.contentTypes[uid], mainField) &&
      permissionChecker.can.read(null, mainField) === true;

    const { filters } = await permissionChecker.sanitizedQuery.read({});

    if (!filters || Object.keys(filters).length === 0) {
      return { readableIds: 'all', canShowTitle, canReadField };
    }

    const { where } = strapi.get('query-params').transform(uid, { filters });
    const rows = await findInBatches([...new Set(versions.map((version) => version.id))], (batch) =>
      strapi.db.query(uid).findMany({
        select: ['id'],
        where: { $and: [{ id: { $in: batch } }, where] },
      })
    );
    const readableIds = new Set(rows.map((row) => String(row.id)));

    return { readableIds, canShowTitle, canReadField };
  };

  /**
   * Creates a function that throws a `ForbiddenError` unless the user can read all the `expected`
   * files matching `where`, applying the conditions of the upload read permission (`is-creator`…)
   * in the database. It runs no query for a user whose permission has no condition.
   */
  const createFilesReadGuard = (userAbility: UserAbility) => {
    const pm = strapi.service('admin::permission').createPermissionsManager({
      ability: userAbility,
      action: ACTIONS.read,
      model: FILE_MODEL_UID,
    });

    if (!pm.isAllowed) {
      throw new errors.ForbiddenError();
    }

    const { filters: conditions } = pm.addPermissionsQueryTo({});
    const isConditional = Object.keys(conditions ?? {}).length > 0;

    return async (where: object, expected: number) => {
      if (!isConditional || expected === 0) return;

      const readable = await strapi.db
        .query(FILE_MODEL_UID)
        .count({ where: { $and: [where, conditions] } });

      if (readable !== expected) {
        throw new errors.ForbiddenError();
      }
    };
  };

  /**
   * Every entry version (draft or published, in any locale) that references one of the files
   * through a media attribute, directly or through components and dynamic zones, whatever the
   * permissions of the user.
   */
  const findReferencingVersions = async (
    fileIds: Data.ID[],
    getMainField = createMainFieldReader()
  ): Promise<ReferencingVersion[]> => {
    const owners = await resolveEntryOwners(await findDirectOwners(fileIds));

    const ownersByContentType = new Map<UID.ContentType, Owner[]>();

    for (const owner of owners) {
      addTo(ownersByContentType, owner.uid as UID.ContentType, owner);
    }

    const versions: ReferencingVersion[][] = await async.map(
      [...ownersByContentType],
      async ([uid, contentTypeOwners]: [UID.ContentType, Owner[]]) =>
        findEntryVersions(uid, contentTypeOwners, await getMainField(uid)),
      { concurrency: 1 } // one content type at a time, see BATCH_CONCURRENCY
    );

    return versions.flat();
  };

  return {
    // The main field reader is shared within a request only, so callers can't pass one
    findReferencingVersions: (fileIds: Data.ID[]) => findReferencingVersions(fileIds),

    /**
     * The page of documents that reference one of the files, as the user's ability sees them:
     * the same versions and main fields the Content Manager shows them. Documents without any
     * readable version are only counted as hidden.
     */
    async findReferencesPage(
      fileIds: Data.ID[],
      { userAbility, ...options }: FindReferencesPageOptions
    ) {
      const getMainField = createMainFieldReader();
      const versions = await findReferencingVersions(fileIds, getMainField);
      const defaultLocale = await strapi.localization.getDefaultLocale();

      const versionsByContentType = new Map<UID.ContentType, ReferencingVersion[]>();

      for (const version of versions) {
        addTo(versionsByContentType, version.contentTypeUid, version);
      }

      const readable = new Set<ReferencingVersion>();
      const pageVersions: ReferencingVersion[] = [];

      await async.map(
        [...versionsByContentType],
        async ([uid, contentTypeVersions]: [UID.ContentType, ReferencingVersion[]]) => {
          const { readableIds, canShowTitle, canReadField } = await findReadAccess(
            uid,
            contentTypeVersions,
            userAbility,
            await getMainField(uid)
          );

          for (const version of contentTypeVersions) {
            // A reference through a field the user cannot read is left out, as the Content
            // Manager hides that field
            const fields = version.fields.filter((field) => canReadField(field.path));
            const pageVersion = {
              ...version,
              // Like the homepage widgets: the document id when the main field can't be shown,
              // `null` (shown as "Untitled") when it is empty
              title: canShowTitle ? version.title : String(version.documentId),
              requiredField: fields.some((field) => field.requiredField),
              fields,
            };

            const isReadableRow = readableIds === 'all' || readableIds.has(String(version.id));

            if (isReadableRow && fields.length > 0) {
              readable.add(pageVersion);
            }

            pageVersions.push(pageVersion);
          }
        },
        { concurrency: 1 } // one content type at a time, see BATCH_CONCURRENCY
      );

      return buildReferencesPage(pageVersions, {
        ...options,
        canRead: (version) => readable.has(version),
        defaultLocale,
        getDisplayName: (uid) => strapi.contentTypes[uid].info.displayName,
      });
    },

    /**
     * How many documents use the selected files and the files of the selected folders (subfolders
     * included). Every document counts, whatever the user can read, but all the files must be
     * readable: throws a `ForbiddenError` otherwise, and a `ValidationError` listing the ids of the
     * files and folders that don't exist.
     *
     * Folders are counted in the database; only the files that are used are loaded.
     */
    async findUsageCounts({ fileIds, folderIds, userAbility }: FindUsageCountsOptions) {
      const assertCanReadFiles = createFilesReadGuard(userAbility);

      const fileRows: { id: Data.ID; name: string; folderPath: string | null }[] =
        await findInBatches(fileIds, (batch) =>
          strapi.db.query(FILE_MODEL_UID).findMany({
            select: ['id', 'name', 'folderPath'],
            where: { id: { $in: batch } },
          })
        );
      const folderRows: { id: Data.ID; path: string }[] = await findInBatches(folderIds, (batch) =>
        strapi.db.query(FOLDER_MODEL_UID).findMany({
          select: ['id', 'path'],
          where: { id: { $in: batch } },
        })
      );

      const unknownFileIds = findUnknownIds(fileIds, fileRows);
      const unknownFolderIds = findUnknownIds(folderIds, folderRows);

      if (unknownFileIds.length > 0 || unknownFolderIds.length > 0) {
        throw new errors.ValidationError("Some files or folders don't exist", {
          unknownFileIds,
          unknownFolderIds,
        });
      }

      await async.map(
        toBatches(fileIds),
        (batch: Data.ID[]) => assertCanReadFiles({ id: { $in: batch } }, batch.length),
        { concurrency: BATCH_CONCURRENCY }
      );

      // In the order of the request
      const byId = <T extends { id: Data.ID }>(rows: T[]) =>
        new Map(rows.map((row) => [String(row.id), row]));
      const filesById = byId(fileRows);
      const foldersById = byId(folderRows);
      const files = fileIds.map((id) => filesById.get(String(id))!);

      const folders: BuildUsageCountsOptions['folders'] = await async.map(
        folderIds.map((id) => foldersById.get(String(id))!),
        async ({ id, path }: { id: Data.ID; path: string }) => {
          const assets = await strapi.db.query(FILE_MODEL_UID).count({ where: inFolder(path) });
          await assertCanReadFiles(inFolder(path), assets);

          const usedFiles = await strapi.db.query(FILE_MODEL_UID).findMany({
            select: ['id', 'name'],
            where: {
              $and: [inFolder(path), { id: { $in: getService('file').getUsedFileIdsSubquery() } }],
            },
            orderBy: { id: 'asc' },
          });

          return { id, path, assets, files: usedFiles };
        },
        { concurrency: 1 } // one folder at a time, see BATCH_CONCURRENCY
      );

      const versions = await findReferencingVersions([
        ...files.map((file) => file.id),
        ...folders.flatMap((folder) => folder.files.map((file) => file.id)),
      ]);

      return buildUsageCounts(versions, { files, folders });
    },
  };
};

export { createAssetReferencesService };
