import { chunk } from 'lodash';
import { contentTypes as contentTypesUtils, errors } from '@strapi/utils';

import type { Core, Data, Schema, UID } from '@strapi/types';

import { FILE_MODEL_UID } from '../../constants';
import { buildReferencesPage } from './build-references-page';
import type { BuildReferencesPageOptions, ReferencingVersion } from './build-references-page';

// Ids are bound as query parameters, so they are looked up in batches that stay well below the
// bind parameter limit of every supported database
const BATCH_SIZE = 500;

/** A row (entry or component instance) that references the asset, and how */
type Owner = { uid: UID.Schema; id: Data.ID; requiredField: boolean };

/** The part of an admin permission that decides which content types and locales it reads */
type ReadPermission = {
  action: string;
  subject?: string | null;
  properties?: { locales?: string[] | null };
};

type FindReferencesPageOptions = Pick<
  BuildReferencesPageOptions,
  'status' | 'search' | 'page' | 'pageSize'
> & { permissions: ReadPermission[] };

const READ_ACTION = 'plugin::content-manager.explorer.read';

const SCALAR_EXCLUDED_TYPES = new Set(['relation', 'media', 'component', 'dynamiczone']);

const addTo = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
  const values = map.get(key);

  if (values) {
    values.push(value);
  } else {
    map.set(key, [value]);
  }
};

const toTitle = (value: unknown) =>
  value === null || value === undefined || value === '' ? null : String(value);

/**
 * Whether the permissions read a content type in a locale. Only the content type and the
 * `locales` property count: entry-level conditions are ignored, so a document is never hidden
 * because of the values of one of its versions. `locales: null` grants every locale, the same
 * way the i18n permission engine handles it.
 */
const createCanRead = (permissions: ReadPermission[]) => {
  const readable = new Map<string, { allLocales: boolean; locales: Set<string> }>();

  for (const { action, subject, properties } of permissions) {
    if (action !== READ_ACTION || !subject) continue;

    const entry = readable.get(subject) ?? { allLocales: false, locales: new Set<string>() };

    if (properties?.locales === null) {
      entry.allLocales = true;
    } else {
      properties?.locales?.forEach((locale) => entry.locales.add(locale));
    }

    readable.set(subject, entry);
  }

  return (uid: UID.ContentType, locale: string | null) => {
    const entry = readable.get(uid);

    if (!entry) return false;

    return locale === null || entry.allLocales || entry.locales.has(locale);
  };
};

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
      throw new errors.ApplicationError(
        'The related attribute of the file model has no morph join table'
      );
    }

    const { name: tableName, joinColumn, morphColumn } = related.joinTable;
    const idColumn = morphColumn.idColumn.name;
    const typeColumn = morphColumn.typeColumn.name;
    const fieldColumn = strapi.db.metadata.identifiers.FIELD_COLUMN;

    const owners: Owner[] = [];

    for (const batch of chunk([...new Set(fileIds)], BATCH_SIZE)) {
      const rows = await strapi.db
        .getConnection(tableName)
        .select(idColumn, typeColumn, fieldColumn)
        .whereIn(joinColumn.name, batch);

      for (const row of rows) {
        // A morph type column holds any model uid, so it is only trusted once the model exists
        const uid = row[typeColumn] as UID.Schema;

        if (
          !strapi.contentTypes[uid as UID.ContentType] &&
          !strapi.components[uid as UID.Component]
        ) {
          continue;
        }

        owners.push({
          uid,
          id: row[idColumn],
          requiredField: isRequiredMedia(uid, row[fieldColumn]),
        });
      }
    }

    return owners;
  };

  /**
   * The parent (entry or component instance) of each of the given instances of a component,
   * found in the `*_cmps` join tables of the schemas that can embed the component.
   * Instances without a parent, such as component rows left behind by a deleted entry, are not
   * in the map.
   */
  const findComponentParents = async (componentUid: UID.Component, componentIds: Data.ID[]) => {
    const { identifiers } = strapi.db.metadata;
    const typeColumn = identifiers.getNameFromTokens([
      { name: 'component_type', compressible: false },
    ]);

    const parents = new Map<string, { uid: UID.Schema; id: Data.ID }>();
    const candidates: (Schema.ContentType | Schema.Component)[] = [
      ...Object.values(strapi.contentTypes),
      ...Object.values(strapi.components),
    ];

    for (const parent of candidates) {
      const fields = Object.entries(parent.attributes)
        .filter(
          ([, attribute]) =>
            (attribute.type === 'component' && attribute.component === componentUid) ||
            (attribute.type === 'dynamiczone' && attribute.components.includes(componentUid))
        )
        .map(([name]) => name);

      if (fields.length === 0) continue;

      // Component and dynamic zone attributes of a schema share the same join table
      const joinTable = (strapi.db.metadata.get(parent.uid).attributes[fields[0]] as any).joinTable;
      const entityColumn = joinTable.joinColumn.name;
      const componentColumn =
        joinTable.inverseJoinColumn?.name ?? joinTable.morphColumn.idColumn.name;

      const pendingIds = componentIds.filter((id) => !parents.has(String(id)));

      for (const batch of chunk(pendingIds, BATCH_SIZE)) {
        const rows = await strapi.db
          .getConnection(joinTable.name)
          .select(entityColumn, componentColumn)
          .where(typeColumn, componentUid)
          .whereIn(identifiers.FIELD_COLUMN, fields)
          .whereIn(componentColumn, batch);

        for (const row of rows) {
          parents.set(String(row[componentColumn]), { uid: parent.uid, id: row[entityColumn] });
        }
      }
    }

    return parents;
  };

  /**
   * Replaces each component instance by the entry that owns it, one nesting level at a time, so
   * the number of queries depends on the depth of the schemas, not on the number of references.
   */
  const resolveEntryOwners = async (owners: Owner[]) => {
    const entries: Owner[] = [];
    let pending = owners;

    while (pending.length > 0) {
      const components = new Map<UID.Component, Owner[]>();

      for (const owner of pending) {
        if (strapi.components[owner.uid as UID.Component]) {
          addTo(components, owner.uid as UID.Component, owner);
        } else {
          entries.push(owner);
        }
      }

      const lifted: Owner[] = [];

      for (const [uid, instances] of components) {
        const parents = await findComponentParents(uid, [
          ...new Set(instances.map((owner) => owner.id)),
        ]);

        for (const owner of instances) {
          const parent = parents.get(String(owner.id));

          if (parent) {
            lifted.push({ ...parent, requiredField: owner.requiredField });
          }
        }
      }

      pending = lifted;
    }

    return entries;
  };

  const findEntryVersions = async (
    uid: UID.ContentType,
    owners: Owner[]
  ): Promise<ReferencingVersion[]> => {
    const model = strapi.contentTypes[uid];
    const isLocalized = strapi.localization.isLocalizedContentType(model);
    const hasDraftAndPublish = contentTypesUtils.hasDraftAndPublish(model);

    const { settings } = await strapi
      .plugin('content-manager')
      .service('content-types')
      .findConfiguration({ uid });
    const mainField: string = settings.mainField;
    const hasTitle = !SCALAR_EXCLUDED_TYPES.has(model.attributes[mainField]?.type ?? 'id');

    const requiredByEntry = new Map<string, boolean>();

    for (const owner of owners) {
      const key = String(owner.id);
      requiredByEntry.set(key, Boolean(requiredByEntry.get(key)) || owner.requiredField);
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

    const rows: any[] = [];

    for (const batch of chunk([...requiredByEntry.keys()], BATCH_SIZE)) {
      rows.push(
        ...(await strapi.db.query(uid).findMany({ select, where: { id: { $in: batch } } }))
      );
    }

    const isPublished = (row: any) => !hasDraftAndPublish || row.publishedAt !== null;
    const localeKey = (documentId: Data.DocumentID, locale: string | null) =>
      `${documentId}:${locale}`;

    // A draft is `modified` rather than `draft` when its locale has a published version, even one
    // that does not reference the asset
    const publishedLocales = new Set<string>();
    const draftDocumentIds = [
      ...new Set(rows.filter((row) => !isPublished(row)).map((row) => row.documentId)),
    ];

    for (const batch of chunk(draftDocumentIds, BATCH_SIZE)) {
      const publishedRows = await strapi.db.query(uid).findMany({
        select: ['documentId', ...(isLocalized ? ['locale'] : [])],
        where: { documentId: { $in: batch }, publishedAt: { $notNull: true } },
      });

      for (const row of publishedRows) {
        publishedLocales.add(localeKey(row.documentId, isLocalized ? row.locale : null));
      }
    }

    return rows.map((row) => {
      const locale = isLocalized ? row.locale : null;

      return {
        contentTypeUid: uid,
        documentId: row.documentId,
        locale,
        isPublished: isPublished(row),
        localeHasPublishedVersion:
          isPublished(row) || publishedLocales.has(localeKey(row.documentId, locale)),
        updatedAt: row.updatedAt,
        title: hasTitle ? toTitle(row[mainField]) : null,
        requiredField: requiredByEntry.get(String(row.id)) ?? false,
      };
    });
  };

  /**
   * Every entry version (draft or published, in any locale) that references one of the files
   * through a media attribute, directly or through components and dynamic zones, whatever the
   * permissions of the user.
   */
  const findReferencingVersions = async (fileIds: Data.ID[]): Promise<ReferencingVersion[]> => {
    const owners = await resolveEntryOwners(await findDirectOwners(fileIds));

    const ownersByContentType = new Map<UID.ContentType, Owner[]>();

    for (const owner of owners) {
      addTo(ownersByContentType, owner.uid as UID.ContentType, owner);
    }

    const versions: ReferencingVersion[] = [];

    for (const [uid, contentTypeOwners] of ownersByContentType) {
      versions.push(...(await findEntryVersions(uid, contentTypeOwners)));
    }

    return versions;
  };

  return {
    findReferencingVersions,

    /**
     * The page of documents that reference one of the files, as the given admin permissions
     * see it: documents the user cannot read are only counted as hidden.
     */
    async findReferencesPage(
      fileIds: Data.ID[],
      { permissions, ...options }: FindReferencesPageOptions
    ) {
      const [versions, defaultLocale] = await Promise.all([
        findReferencingVersions(fileIds),
        strapi.localization.getDefaultLocale(),
      ]);

      return buildReferencesPage(versions, {
        ...options,
        canRead: createCanRead(permissions),
        defaultLocale,
        getDisplayName: (uid) => strapi.contentTypes[uid].info.displayName,
      });
    },
  };
};

export { createAssetReferencesService };
