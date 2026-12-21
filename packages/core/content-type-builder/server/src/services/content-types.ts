import _, { get } from 'lodash';

import { contentTypes as contentTypesUtils, errors } from '@strapi/utils';
import type { Core, UID, Struct } from '@strapi/types';
import { formatAttributes, replaceTemporaryUIDs } from '../utils/attributes';
import { emitSchemaEvent } from '../utils/events';
import { getService } from '../utils';
import createBuilder from './schema-builder';
import { finalizeSchemaMutation, rollbackSchemaMutation } from './schema-mutation';
import { coreUids, pluginsUids } from './constants';
import type {
  ContentTypeHandler,
  ContentTypesService,
  CreateContentTypePayload,
} from '../types/services';

const { ApplicationError } = errors;

export const isCTBOwnedApplicationContentType = ((uid: UID.ContentType): boolean =>
  uid.startsWith('api::')) satisfies Core.Implements<
  ContentTypesService['isCTBOwnedApplicationContentType']
>;

export const assertCTBOwnedApplicationContentType = ((uid: UID.ContentType): void => {
  if (!isCTBOwnedApplicationContentType(uid)) {
    throw new ApplicationError(`Content type "${uid}" is not managed by CTB and cannot be deleted`);
  }
}) satisfies Core.Implements<ContentTypesService['assertCTBOwnedApplicationContentType']>;

const pruneFolderReferences = (uids: UID.ContentType[]) => {
  return getService('content-structure').commitFromUpdate({ deletedUids: new Set(uids) });
};

export const isContentTypeVisible = ((model: Struct.ContentTypeSchema) =>
  get(model, 'pluginOptions.content-type-builder.visible', true) ===
  true) satisfies Core.Implements<ContentTypesService['isContentTypeVisible']>;

export const getRestrictRelationsTo = ((contentType: Struct.ContentTypeSchema) => {
  const { uid } = contentType;
  if (uid === coreUids.STRAPI_USER) {
    // TODO: replace with an obj { relation: 'x', bidirectional: true|false }
    return ['oneWay', 'manyWay'];
  }

  if (
    uid.startsWith(coreUids.PREFIX) ||
    uid === pluginsUids.UPLOAD_FILE ||
    !isContentTypeVisible(contentType)
  ) {
    return [];
  }

  return null;
}) satisfies Core.Implements<ContentTypesService['getRestrictRelationsTo']>;

/**
 * Format a contentType info to be used by the front-end
 */
export const formatContentType = ((contentType) => {
  const { uid, kind, modelName, plugin, collectionName, info } = contentType;

  return {
    uid,
    plugin,
    apiID: modelName,
    schema: {
      ...contentTypesUtils.getOptions(contentType),
      displayName: info.displayName,
      singularName: info.singularName,
      pluralName: info.pluralName,
      description: _.get(info, 'description', ''),
      pluginOptions: contentType.pluginOptions,
      kind: kind || 'collectionType',
      collectionName,
      attributes: formatAttributes(contentType),
      visible: isContentTypeVisible(contentType),
      restrictRelationsTo: getRestrictRelationsTo(contentType),
    },
  };
}) satisfies Core.Implements<ContentTypesService['formatContentType']>;

export const createContentTypes = (async (
  contentTypes: Core.IsStrict extends true ? CreateContentTypePayload[] : any[]
) => {
  const builder = createBuilder();
  const createdContentTypes: Core.IsStrict extends true ? ContentTypeHandler[] : any[] = [];
  const generatedApiNames: string[] = [];
  let schemaAlreadyRolledBack = false;

  try {
    for (const contentType of contentTypes) {
      createdContentTypes.push(
        await createContentType(contentType, {
          defaultBuilder: builder,
          generatedApiNames,
          deferEvent: true,
        })
      );
    }

    const schemaFilesWritten = await builder.writeFiles();
    if (!schemaFilesWritten) {
      schemaAlreadyRolledBack = true;
      throw new ApplicationError('Invalid schema edition');
    }
  } catch (error) {
    const apiHandler = strapi
      .plugin('content-type-builder')
      .service('api-handler') as typeof import('./api-handler');
    await rollbackSchemaMutation({
      builder,
      apiHandler,
      generatedApiNames,
      schemaAlreadyRolledBack,
    });

    throw error;
  }

  for (const contentType of createdContentTypes) {
    await emitSchemaEvent('content-type.create', { contentType });
  }

  return createdContentTypes;
}) satisfies Core.Implements<ContentTypesService['createContentTypes']>;

type CreateContentTypeOptions = {
  defaultBuilder?: any; // TODO
  generatedApiNames?: string[];
  deferEvent?: boolean;
};

/**
 * The HTTP validators require a non-empty `displayName`; direct service callers must provide
 * one too, otherwise the schema builder writes a schema the core validator rejects at the
 * next load and the app no longer boots. Run it before anything is written.
 */
export const assertValidDisplayName = ((displayName: unknown): void => {
  if (typeof displayName !== 'string' || displayName === '') {
    throw new ApplicationError('A content type requires a displayName');
  }
}) satisfies Core.Implements<ContentTypesService['assertValidDisplayName']>;

/**
 * Creates a content type and handle the nested components sent with it
 */
export const createContentType = (async (
  { contentType, components },
  options: CreateContentTypeOptions = {}
) => {
  assertValidDisplayName(contentType?.displayName);

  const builder = options.defaultBuilder || createBuilder();
  const uidMap = builder.createNewComponentUIDMap(components || []);

  const replaceTmpUIDs = replaceTemporaryUIDs(uidMap);

  const newContentType = builder.createContentType(replaceTmpUIDs(contentType));

  // allow components to target the new contentType
  const targetContentType = (infos: any) => {
    Object.keys(infos.attributes).forEach((key) => {
      const { target } = infos.attributes[key];
      if (target === '__contentType__') {
        infos.attributes[key].target = newContentType.uid;
      }
    });

    return infos;
  };

  components?.forEach((component: any) => {
    const options = replaceTmpUIDs(targetContentType(component));

    if (!_.has(component, 'uid')) {
      return builder.createComponent(options);
    }

    return builder.editComponent(options);
  });

  if (!options.defaultBuilder) {
    builder.assertRelationPairs();
  }

  const generatedApiNames = options.generatedApiNames ?? [];
  let schemaAlreadyRolledBack = false;

  try {
    // Generate before writing the schema so a successful mutation retains the existing layout.
    if (!contentType.plugin) {
      generatedApiNames.push(contentType.singularName);

      await generateAPI({
        displayName: contentType.displayName,
        singularName: contentType.singularName,
        pluralName: contentType.pluralName,
        kind: contentType.kind,
      });
    }

    if (!options.defaultBuilder) {
      const schemaFilesWritten = await builder.writeFiles();
      if (!schemaFilesWritten) {
        schemaAlreadyRolledBack = true;
        throw new ApplicationError('Invalid schema edition');
      }
    }
  } catch (error) {
    if (!options.defaultBuilder) {
      const apiHandler = strapi
        .plugin('content-type-builder')
        .service('api-handler') as typeof import('./api-handler');
      await rollbackSchemaMutation({
        builder,
        apiHandler,
        generatedApiNames,
        schemaAlreadyRolledBack,
      });
    }

    throw error;
  }

  if (!options.deferEvent) {
    await emitSchemaEvent('content-type.create', { contentType: newContentType });
  }

  return newContentType;
}) satisfies Core.Implements<ContentTypesService['createContentType']>;

/**
 * Generate an API skeleton
 */
export const generateAPI = (({
  singularName,
  kind = 'collectionType',
  pluralName,
  displayName,
}) => {
  // The generated schema.json is written as is, so a missing name breaks the next boot.
  assertValidDisplayName(displayName);

  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const strapiGenerators = require('@strapi/generators');
  return strapiGenerators.generate(
    'content-type',
    {
      kind,
      singularName,
      id: singularName,
      pluralName,
      displayName,
      destination: 'new',
      bootstrapApi: true,
      attributes: [],
    },
    { dir: strapi.dirs.app.root }
  );
}) satisfies Core.Implements<ContentTypesService['generateAPI']>;

/**
 * A document can span several rows (draft and published versions, one per locale),
 * so compare documentIds instead of counting rows.
 * A row without documentId (raw SQL, imports) cannot be tied to any document, so it
 * counts as another one. `$ne` alone would skip it, as SQL `<>` never matches NULL.
 */
const hasMultipleDocuments = async (uid: UID.ContentType) => {
  const firstEntry = await strapi.db.query(uid).findOne({
    select: ['documentId'],
    where: { documentId: { $notNull: true } },
  });
  if (firstEntry === null) {
    const rowsCount = await strapi.db.query(uid).count();
    return rowsCount > 1;
  }

  const otherDocumentsCount = await strapi.db.query(uid).count({
    where: {
      $or: [{ documentId: { $ne: firstEntry.documentId } }, { documentId: { $null: true } }],
    },
  });

  return otherDocumentsCount > 0;
};

/**
 * A single type holds one document, so refuse the switch while several exist.
 */
export const assertCanConvertToSingleType = (async (uid: UID.ContentType) => {
  if ((await hasMultipleDocuments(uid)) === true) {
    throw new ApplicationError(
      'You cannot convert a collectionType to a singleType when having multiple entries in DB'
    );
  }
}) satisfies Core.Implements<ContentTypesService['assertCanConvertToSingleType']>;

/**
 * Edits a contentType and handle the nested contentTypes sent with it
 */
export const editContentType = (async (uid: UID.ContentType, { contentType, components = [] }) => {
  // Without `displayName` the builder keeps the stored one.
  if (contentType.displayName !== undefined) {
    assertValidDisplayName(contentType.displayName);
  }

  const builder = createBuilder();

  if (builder.contentTypes.has(uid) === false) {
    throw new ApplicationError('contentType.notFound');
  }

  const previousSchema = builder.contentTypes.get(uid).schema;
  const isPluginContentType = Boolean(builder.contentTypes.get(uid).plugin);
  const previousKind = previousSchema.kind;
  const newKind = contentType.kind || previousKind;

  // Restore non-visible attributes from previous schema
  const previousAttributes = previousSchema.attributes;
  const prevNonVisibleAttributes = contentTypesUtils
    .getNonVisibleAttributes(previousSchema)
    .reduce((acc, key) => {
      if (key in previousAttributes) {
        acc[key] = previousAttributes[key];
      }

      return acc;
    }, {} as any);
  contentType.attributes = _.merge(prevNonVisibleAttributes, contentType.attributes);

  if (newKind !== previousKind && newKind === 'singleType') {
    await assertCanConvertToSingleType(uid);
  }

  const uidMap = builder.createNewComponentUIDMap(components);
  const replaceTmpUIDs = replaceTemporaryUIDs(uidMap);

  const updatedContentType = builder.editContentType({
    uid,
    ...replaceTmpUIDs(contentType),
  });

  components.forEach((component: any) => {
    if (!_.has(component, 'uid')) {
      return builder.createComponent(replaceTmpUIDs(component));
    }

    return builder.editComponent(replaceTmpUIDs(component));
  });

  builder.assertRelationPairs();

  if (newKind !== previousKind) {
    let schemaAlreadyRolledBack = false;
    const apiHandler = strapi
      .plugin('content-type-builder')
      .service('api-handler') as typeof import('./api-handler');
    await apiHandler.backup(uid);

    try {
      await apiHandler.clear(uid, { preserveBackup: true });

      if (!isPluginContentType) {
        // generate new api skeleton
        await generateAPI({
          displayName: updatedContentType.schema.info.displayName,
          singularName: updatedContentType.schema.info.singularName,
          pluralName: updatedContentType.schema.info.pluralName,
          kind: updatedContentType.schema.kind,
        });
      }

      // The rows of renamed components are rewritten below, with the folder commit.
      const schemaFilesWritten = await builder.writeFiles({ renameComponentRows: false });
      if (!schemaFilesWritten) {
        schemaAlreadyRolledBack = true;
        throw new ApplicationError('Invalid schema edition');
      }

      // The folder commit runs inside the row transaction: if it fails, the rows are rolled
      // back and the catch restores the files. Filesystem only, no database call in here.
      await builder.renameComponentRows({ beforeCommit: () => pruneFolderReferences([uid]) });
    } catch (error) {
      await rollbackSchemaMutation({
        builder,
        apiHandler,
        backedUpApiUids: [uid],
        schemaAlreadyRolledBack,
      });

      throw error;
    }

    for (const error of await finalizeSchemaMutation({ apiHandler, backedUpApiUids: [uid] })) {
      strapi.log.error(error);
    }

    await emitSchemaEvent('content-type.update', { contentType: updatedContentType });

    return updatedContentType;
  }

  const filesWritten = await builder.writeFiles();

  // The builder already rolled the files back
  if (filesWritten === false) {
    throw new ApplicationError('Invalid schema edition');
  }

  await emitSchemaEvent('content-type.update', { contentType: updatedContentType });

  return updatedContentType;
}) satisfies Core.Implements<ContentTypesService['editContentType']>;

export const deleteContentTypes = (async (uids: UID.ContentType[]) => {
  uids.forEach((uid) => assertCTBOwnedApplicationContentType(uid));

  const builder = createBuilder();
  const apiHandler = strapi
    .plugin('content-type-builder')
    .service('api-handler') as typeof import('./api-handler');

  const deletedContentTypes: any[] = [];
  const backedUpApiUids: UID.ContentType[] = [];
  let schemaAlreadyRolledBack = false;

  try {
    for (const uid of uids) {
      await apiHandler.backup(uid);
      backedUpApiUids.push(uid);
      deletedContentTypes.push(builder.deleteContentType(uid));
    }

    const schemaFilesWritten = await builder.writeFiles();
    if (!schemaFilesWritten) {
      schemaAlreadyRolledBack = true;
      throw new ApplicationError('Invalid schema edition');
    }

    for (const uid of uids) {
      await apiHandler.clear(uid, { preserveBackup: true });
    }

    await pruneFolderReferences(uids);
  } catch (error) {
    await rollbackSchemaMutation({
      builder,
      apiHandler,
      backedUpApiUids,
      schemaAlreadyRolledBack,
    });

    throw error;
  }

  for (const error of await finalizeSchemaMutation({ apiHandler, backedUpApiUids })) {
    strapi.log.error(error);
  }

  for (const contentType of deletedContentTypes) {
    await emitSchemaEvent('content-type.delete', { contentType });
  }
}) satisfies Core.Implements<ContentTypesService['deleteContentTypes']>;

/**
 * Deletes a content type and the api files related to it
 */
export const deleteContentType = (async (
  uid: UID.ContentType,
  defaultBuilder: Core.IsStrict extends true
    ? ReturnType<typeof createBuilder> | undefined
    : any = undefined
) => {
  assertCTBOwnedApplicationContentType(uid);

  const builder = defaultBuilder || createBuilder();
  // make a backup
  const apiHandler = strapi
    .plugin('content-type-builder')
    .service('api-handler') as typeof import('./api-handler');
  await apiHandler.backup(uid);

  let contentType;
  let schemaAlreadyRolledBack = false;

  if (!defaultBuilder) {
    try {
      contentType = builder.deleteContentType(uid);
      const schemaFilesWritten = await builder.writeFiles();
      if (!schemaFilesWritten) {
        schemaAlreadyRolledBack = true;
        throw new ApplicationError('Invalid schema edition');
      }
      await apiHandler.clear(uid, { preserveBackup: true });
      await pruneFolderReferences([uid]);
    } catch (error) {
      await rollbackSchemaMutation({
        builder,
        apiHandler,
        backedUpApiUids: [uid],
        schemaAlreadyRolledBack,
      });

      throw error;
    }

    for (const error of await finalizeSchemaMutation({ apiHandler, backedUpApiUids: [uid] })) {
      strapi.log.error(error);
    }
  } else {
    contentType = builder.deleteContentType(uid);
  }

  if (!defaultBuilder) {
    await emitSchemaEvent('content-type.delete', { contentType });
  }

  return contentType;
}) satisfies Core.Implements<ContentTypesService['deleteContentType']>;
