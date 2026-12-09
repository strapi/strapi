import type { Ability } from '@casl/ability';
import type { Core, Data, Modules, Schema, UID } from '@strapi/types';
import { emitAudit, errors, traverseEntity } from '@strapi/utils';
import { omit } from 'lodash';

import { FIELDS_TO_IGNORE, HISTORY_VERSION_UID } from '../constants';
import type { HistoryVersions } from '../../../../shared/contracts';
import type {
  CreateHistoryVersion,
  HistoryVersionDataResponse,
} from '../../../../shared/contracts/history-versions';
import { createServiceUtils, toAuthor, toAuthorColumns } from './utils';
import { getVersionOrigin, type StoredVersionOrigin } from './legacy-versions';
import { getService as getContentManagerService } from '../../utils';
import { sanitizeEntriesWithReadRules } from '../../services/utils/read-entries';
import type { ReadRules } from '../../services/utils/related-permissions';
import { AUDITED_EVENTS, type HistoryRestoreEvent } from '../../audit-logs';

// Needed because the query engine doesn't return any types yet
type HistoryVersionQueryResult = Omit<
  HistoryVersionDataResponse,
  'locale' | 'author' | 'source' | 'createdBy'
> &
  Pick<CreateHistoryVersion, 'locale'> &
  StoredVersionOrigin;

const createHistoryService = ({ strapi }: { strapi: Core.Strapi }) => {
  /**
   * Tells if a relation target is a content type displayed in the content manager, so with content
   * manager read permissions.
   */
  const isContentManagerType = (uid: UID.Schema) => {
    const model = strapi.getModel(uid);

    return (
      model?.modelType === 'contentType' &&
      (model.pluginOptions?.['content-manager'] as { visible?: boolean } | undefined)?.visible !==
        false
    );
  };

  const query = strapi.db.query(HISTORY_VERSION_UID);
  const serviceUtils = createServiceUtils({ strapi });

  const getCreatedBy = (source: CreateHistoryVersion['source']) => {
    switch (source) {
      case 'admin-panel':
      case 'admin-api':
        return strapi.requestContext.get()?.state?.user.id;
      default:
        return null;
    }
  };

  return {
    /** @internal */
    async createVersion({ author, ...historyVersionData }: HistoryVersions.CreateHistoryVersion) {
      await query.create({
        data: {
          ...historyVersionData,
          ...toAuthorColumns(author),
          createdAt: new Date(),
          createdBy: getCreatedBy(historyVersionData.source),
        },
      });
    },

    async findVersionsPage(params: HistoryVersions.GetHistoryVersions.Request): Promise<{
      results: HistoryVersions.HistoryVersionDataResponse[];
      pagination: HistoryVersions.Pagination;
    }> {
      const schema = strapi.getModel(params.query.contentType);
      const isLocalizedContentType = serviceUtils.isLocalizedContentType(schema);
      const defaultLocale = await serviceUtils.getDefaultLocale();

      let locale = null;
      if (isLocalizedContentType) {
        locale = params.query.locale || defaultLocale;
      }

      // NOTE: We get the IDs first because sorting full rows runs MySQL/MariaDB out of sort memory
      // See: https://github.com/strapi/strapi/issues/27393
      const [{ results: versionRows, pagination }, localeDictionary] = await Promise.all([
        query.findPage({
          // Only pagination comes from the request: other query keys would apply to the history
          // version model, whose `data` column holds every field of the entry.
          page: params.query.page,
          pageSize: params.query.pageSize,
          select: ['id'],
          where: {
            $and: [
              { contentType: params.query.contentType },
              ...(params.query.documentId ? [{ relatedDocumentId: params.query.documentId }] : []),
              ...(locale ? [{ locale }] : []),
            ],
          },
          orderBy: [{ createdAt: 'desc' }],
        }),
        serviceUtils.getLocaleDictionary(),
      ]);

      const ids = versionRows.map((version) => version.id);
      const versions = ids.length
        ? await query.findMany({
            where: { id: { $in: ids } },
            populate: ['createdBy'],
          })
        : [];
      const versionsById = new Map(versions.map((version) => [version.id, version]));
      const results = ids
        .map((id) => versionsById.get(id))
        .filter(Boolean) as HistoryVersionQueryResult[];

      /**
       * Sanitizes the related entries of a content type displayed in the content manager with the
       * user's read rules on it. The entries are loaded without the attributes the read conditions
       * use, which are loaded to check the rules. The related entries the user can't read only
       * keep the fields identifying them, and their status.
       */
      const sanitizeRelatedEntries = async (
        uid: UID.ContentType,
        readRules: ReadRules,
        relatedEntries: Array<{ id?: unknown; status?: unknown; [key: string]: unknown }>
      ) => {
        const sanitizedEntries = await sanitizeEntriesWithReadRules({
          strapi,
          uid,
          readRules,
          entries: relatedEntries,
        });

        return sanitizedEntries.map((sanitizedEntry, index) => ({
          ...sanitizedEntry,
          status: relatedEntries[index].status,
        }));
      };

      const populateEntry = async (entry: HistoryVersionQueryResult) => {
        return traverseEntity(
          async (options, utils) => {
            if (options.key === 'id' && options.schema.modelType === 'component') {
              // Ids on components throw an error when restoring
              utils.remove('id');
              return;
            }

            if (!options.attribute) return;
            if (!options.value) return;

            const currentValue: any[] = Array.isArray(options.value)
              ? options.value
              : [options.value];

            if (
              options.attribute.type === 'relation' &&
              // TODO: handle polymorphic relations
              options.attribute.relation !== 'morphToOne' &&
              options.attribute.relation !== 'morphToMany'
            ) {
              if (options.attribute.target === 'admin::user') {
                const adminUsers = await Promise.all(
                  currentValue.map((userToPopulate) => {
                    if (userToPopulate == null) {
                      return null;
                    }

                    return strapi.db.query('admin::user').findOne({
                      where: {
                        ...(userToPopulate.id ? { id: userToPopulate.id } : {}),
                        ...(userToPopulate.documentId
                          ? { documentId: userToPopulate.documentId }
                          : {}),
                      },
                    });
                  })
                );

                utils.set(options.key, adminUsers as any);
              }

              const permissionChecker = getContentManagerService('permission-checker').create({
                // The shared request contract types the ability as `{}`; the controller passes
                // `ctx.state.userAbility`, a CASL `Ability`.
                userAbility: params.state.userAbility as Ability,
                // Morph relations are excluded above, so the relation has a target.
                model: (options.attribute as Schema.Attribute.RelationWithTarget).target,
              });

              const relationAttribute = options.attribute as Schema.Attribute.RelationWithTarget;
              const response = await serviceUtils.buildRelationReponse(
                currentValue,
                relationAttribute
              );
              const sanitizedResults = isContentManagerType(relationAttribute.target)
                ? await sanitizeRelatedEntries(
                    relationAttribute.target,
                    permissionChecker.readRules,
                    response.results
                  )
                : await Promise.all(
                    response.results.map((media) => permissionChecker.sanitizeOutput(media))
                  );

              utils.set(options.key, {
                results: sanitizedResults,
                meta: response.meta,
              });
            }

            if (options.attribute.type === 'media') {
              const permissionChecker = getContentManagerService('permission-checker').create({
                userAbility: params.state.userAbility as Ability,
                model: 'plugin::upload.file',
              });

              const response = await serviceUtils.buildMediaResponse(currentValue);
              const sanitizedResults = await Promise.all(
                response.results.map((media) => permissionChecker.sanitizeOutput(media))
              );

              utils.set(options.key, {
                results: sanitizedResults,
                meta: response.meta,
              });
            }
          },
          {
            schema,
            getModel: strapi.getModel.bind(strapi),
          },
          entry.data
        );
      };

      const origins = results.map(getVersionOrigin);
      const authorNameDictionary = await serviceUtils.getAuthorNameDictionary(
        origins.map(({ author }) => author)
      );

      const formattedResults: any[] = await Promise.all(
        results.map(async (result, index) => {
          return {
            ...omit(result, ['authorType', 'authorModel', 'authorId']),
            source: origins[index].source,
            author: toAuthor(origins[index].author, authorNameDictionary),
            data: await populateEntry(result),
            meta: {
              unknownAttributes: serviceUtils.getSchemaAttributesDiff(
                result.schema,
                strapi.getModel(params.query.contentType).attributes
              ),
            },
            locale: result.locale ? localeDictionary[result.locale] : null,
          };
        })
      );

      return {
        results: formattedResults,
        pagination,
      };
    },

    /** @internal */
    async restoreVersion(versionId: Data.ID) {
      const version = await query.findOne({ where: { id: versionId } });

      if (version === null) {
        throw new errors.NotFoundError('History version not found');
      }

      const contentTypeSchemaAttributes = strapi.getModel(version.contentType).attributes;
      const schemaDiff = serviceUtils.getSchemaAttributesDiff(
        version.schema,
        contentTypeSchemaAttributes
      );

      // Set all added attribute values to null
      const dataWithoutAddedAttributes = Object.keys(schemaDiff.added).reduce(
        (currentData, addedKey) => {
          currentData[addedKey] = null;
          return currentData;
        },
        // Clone to avoid mutating the original version data
        structuredClone(version.data)
      );

      // Remove the schema attributes history should ignore
      const schema = structuredClone(version.schema);
      schema.attributes = omit(contentTypeSchemaAttributes, FIELDS_TO_IGNORE);

      const dataWithoutMissingRelations = await traverseEntity(
        async (options, utils) => {
          if (options.key === 'id' && options.schema.modelType === 'component') {
            // Ids on components throw an error when restoring
            utils.remove('id');
            return;
          }

          if (!options.attribute) return;

          if (options.attribute.type === 'component') {
            if (options.attribute.repeatable && options.value === null) {
              // Repeatable Components should always be an array
              utils.set(options.key, [] as any);
            }
          }

          if (options.attribute.type === 'dynamiczone') {
            if (options.value === null) {
              // Dynamic zones should always be an array
              utils.set(options.key, [] as any);
            }
          }

          if (
            options.attribute.type === 'relation' &&
            // TODO: handle polymorphic relations
            options.attribute.relation !== 'morphToOne' &&
            options.attribute.relation !== 'morphToMany'
          ) {
            if (!options.value) return;

            const data = await serviceUtils.getRelationRestoreValue(
              options.value as Modules.Documents.AnyDocument,
              options.attribute as Schema.Attribute.RelationWithTarget
            );

            utils.set(options.key, data as Modules.Documents.AnyDocument);
          }

          if (options.attribute.type === 'media') {
            if (!options.value) return;

            const data = await serviceUtils.getMediaRestoreValue(
              options.value as Modules.Documents.AnyDocument
            );

            utils.set(options.key, data);
          }
        },
        {
          schema,
          getModel: strapi.getModel.bind(strapi),
        },
        dataWithoutAddedAttributes
      );

      const data = omit(dataWithoutMissingRelations, ['id', ...Object.keys(schemaDiff.removed)]);
      const restoredDocument = await strapi.documents(version.contentType).update({
        documentId: version.relatedDocumentId,
        locale: version.locale,
        data,
      });

      if (!restoredDocument) {
        throw new errors.ApplicationError('Failed to restore version');
      }

      await emitAudit({ strapi }, AUDITED_EVENTS.ENTRY_HISTORY_RESTORE, {
        uid: version.contentType,
        documentId: restoredDocument.documentId,
        locale: version.locale ?? null,
        versionId: version.id,
        versionCreatedAt: new Date(version.createdAt).toISOString(),
      } satisfies HistoryRestoreEvent);

      return restoredDocument;
    },
  };
};

export { createHistoryService };
