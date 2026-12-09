import { difference, omit } from 'lodash';

import { contentTypes } from '@strapi/utils';
import type { Core, Modules, Schema, Data, Struct, UID } from '@strapi/types';

import { FIELDS_TO_IGNORE } from '../constants';
import { getService } from '../utils';
import type {
  CreateHistoryVersion,
  HistoryVersionAuthor,
  HistoryVersionAuthorReference,
  HistoryVersionSource,
} from '../../../../shared/contracts/history-versions';
import type { HistoryVersions } from '../../../../shared/contracts';
import type { RelationResult } from '../../../../shared/contracts/relations';

export const DEFAULT_RETENTION_DAYS = 90;

/**
 * The retention the history delete job applies, from the license's value and the admin setting.
 * Shared with the Plan card's resolver (../entitlements.ts) so the card shows this same figure.
 */
export const computeRetentionDays = (
  licenseRetentionDays: unknown,
  userRetentionDays: number | null | undefined
): number => {
  if (licenseRetentionDays == null) {
    return userRetentionDays ?? DEFAULT_RETENTION_DAYS;
  }

  // The registry can ship the value as a numeric string
  const licenseDays = Number(licenseRetentionDays);

  // Allow users to override the license retention days, but not to increase it
  if (userRetentionDays && userRetentionDays < licenseDays) {
    return userRetentionDays;
  }

  // User didn't provide retention days value, use the license or fallback to default
  return Math.min(licenseDays, DEFAULT_RETENTION_DAYS);
};

export type RequestContext = NonNullable<ReturnType<Modules.RequestContext.RequestContext['get']>>;

interface HistoryOriginAuthor extends Omit<HistoryVersionAuthorReference, 'id'> {
  entityId: Data.ID;
}

export interface HistoryOrigin {
  source: HistoryVersionSource;
  author: HistoryOriginAuthor | null;
}

export type StoredAuthorReference = Omit<HistoryVersionAuthor, 'name'>;

export type AuthorColumns =
  | {
      authorType: StoredAuthorReference['type'];
      authorModel: StoredAuthorReference['model'];
      authorId: StoredAuthorReference['id'];
    }
  | { authorType: null; authorModel: null; authorId: null };

export const toAuthorColumns = (author: HistoryVersionAuthorReference | null): AuthorColumns =>
  author === null
    ? { authorType: null, authorModel: null, authorId: null }
    : {
        authorType: author.type,
        authorModel: author.model,
        authorId: author.id,
      };

export const toAuthorReference = (columns: AuthorColumns): StoredAuthorReference | null =>
  columns.authorType === null
    ? null
    : {
        type: columns.authorType,
        model: columns.authorModel,
        id: columns.authorId,
      };

type AuthorNameDictionary = Record<string, Record<string, string>>;

export const toAuthor = (
  author: StoredAuthorReference | null,
  authorNameDictionary: AuthorNameDictionary
): HistoryVersionAuthor | null => {
  if (!author) {
    return null;
  }

  const name = author.id ? authorNameDictionary[author.model]?.[author.id] : undefined;

  return name === undefined ? { ...author, id: null, name: null } : { ...author, name };
};

interface AdminUserNames {
  username: string | null;
  firstname: string | null;
  lastname: string | null;
  email: string;
}

/**
 * Retrieves the display name of an admin panel user
 */
const getDisplayName = ({ firstname, lastname, username, email }: AdminUserNames): string => {
  if (username) {
    return username;
  }

  // firstname is not required if the user is created with a username
  if (firstname) {
    return `${firstname} ${lastname ?? ''}`.trim();
  }

  return email;
};

type RelationResponse = {
  results: RelationResult[];
  meta: { missingCount: number };
};

const isContentManagerRoute = ({ state }: RequestContext) =>
  state.route?.info?.pluginName === 'content-manager' && state.route?.info?.type === 'admin';

const isContentApiRoute = ({ state }: RequestContext) => state.route?.info?.type === 'content-api';

const isMcpRequest = ({ state }: RequestContext) => state.auth?.strategy?.name === 'mcp';

const resolveSource = (requestContext: RequestContext): HistoryVersionSource | null => {
  if (isMcpRequest(requestContext)) {
    return 'mcp';
  }

  if (isContentManagerRoute(requestContext)) {
    switch (requestContext.state.auth?.strategy?.name) {
      case 'admin-token':
        return 'admin-api';
      default:
        return requestContext.state.user ? 'admin-panel' : null;
    }
  }

  if (isContentApiRoute(requestContext)) {
    return 'content-api';
  }

  return null;
};

/**
 * A relation entry stored in a history version: `{ documentId, locale, publishedAt }`,
 * with a `null` locale for a non-localized target (see `getDeepPopulate`).
 */
type VersionRelationEntry = Modules.Documents.AnyDocument & { locale?: string | null };

export const createServiceUtils = ({ strapi }: { strapi: Core.Strapi }) => {
  const historyAuthors = getService(strapi, 'history-authors');

  /**
   * @description
   * Get the difference between the version schema and the content type schema
   */
  const getSchemaAttributesDiff = (
    versionSchemaAttributes: CreateHistoryVersion['schema'],
    contentTypeSchemaAttributes: Struct.SchemaAttributes
  ) => {
    // Omit the same fields that were omitted when creating a history version
    const sanitizedContentTypeSchemaAttributes = omit(
      contentTypeSchemaAttributes,
      FIELDS_TO_IGNORE
    );

    const reduceDifferenceToAttributesObject = (
      diffKeys: string[],
      source: CreateHistoryVersion['schema']
    ) => {
      return diffKeys.reduce<CreateHistoryVersion['schema']>(
        (previousAttributesObject, diffKey) => {
          previousAttributesObject[diffKey] = source[diffKey];

          return previousAttributesObject;
        },
        {}
      );
    };

    const versionSchemaKeys = Object.keys(versionSchemaAttributes);
    const contentTypeSchemaAttributesKeys = Object.keys(sanitizedContentTypeSchemaAttributes);
    // The attribute is new if it's on the content type schema but not on the version schema
    const uniqueToContentType = difference(contentTypeSchemaAttributesKeys, versionSchemaKeys);
    const added = reduceDifferenceToAttributesObject(
      uniqueToContentType,
      sanitizedContentTypeSchemaAttributes
    );
    // The attribute was removed or renamed if it's on the version schema but not on the content type schema
    const uniqueToVersion = difference(versionSchemaKeys, contentTypeSchemaAttributesKeys);
    const removed = reduceDifferenceToAttributesObject(uniqueToVersion, versionSchemaAttributes);

    return { added, removed };
  };

  /**
   * @description
   * Gets the value to set for a relation when restoring a document
   * @returns
   * The relation if it exists or null
   */
  const getRelationRestoreValue = async (
    versionRelationData: Core.IsStrict extends true
      ? VersionRelationEntry | VersionRelationEntry[]
      : Modules.Documents.AnyDocument | Modules.Documents.AnyDocument[],
    attribute: Schema.Attribute.RelationWithTarget
  ) => {
    if (Array.isArray(versionRelationData)) {
      if (versionRelationData.length === 0) return versionRelationData;

      const existingAndMissingRelations = await Promise.all(
        versionRelationData.map((relation) => {
          return strapi.documents(attribute.target).findOne({
            documentId: relation.documentId,
            locale: relation.locale || undefined,
          });
        })
      );

      return existingAndMissingRelations.filter((relation) => relation !== null);
    }

    return strapi.documents(attribute.target).findOne({
      documentId: versionRelationData.documentId,
      locale: versionRelationData.locale || undefined,
    });
  };

  /**
   * @description
   * Gets the value to set for a media asset when restoring a document
   * @returns
   * The media asset if it exists or null
   */
  const getMediaRestoreValue = async (
    versionRelationData: Modules.Documents.AnyDocument | Modules.Documents.AnyDocument[]
  ) => {
    if (Array.isArray(versionRelationData)) {
      const existingAndMissingMedias = await Promise.all(
        versionRelationData.map((media) => {
          return strapi.db.query('plugin::upload.file').findOne({ where: { id: media.id } });
        })
      );

      return existingAndMissingMedias.filter((media) => media != null);
    }

    return strapi.db
      .query('plugin::upload.file')
      .findOne({ where: { id: versionRelationData.id } });
  };

  const getDefaultLocale = async () => strapi.localization.getDefaultLocale();

  const isLocalizedContentType = (model: Schema.ContentType) =>
    strapi.localization.isLocalizedContentType(model);

  /**
   *
   * @description
   * Creates a dictionary of all locales available
   */
  const getLocaleDictionary = async (): Promise<{
    [key: string]: { name: string; code: string };
  }> => {
    const locales = await strapi.localization.getLocales();

    return locales.reduce<
      Record<string, NonNullable<HistoryVersions.HistoryVersionDataResponse['locale']>>
    >((acc, locale) => {
      acc[locale.code] = { name: locale.name, code: locale.code };

      return acc;
    }, {});
  };

  const findAuthorDocumentId = async ({
    model,
    entityId,
  }: HistoryOriginAuthor): Promise<string | null> => {
    const author: { documentId: string } | null = await strapi.db
      .query(model as UID.Schema)
      .findOne({ select: ['documentId'], where: { id: entityId } });

    return author?.documentId ?? null;
  };

  const findAdminUserNames = async (documentIds: string[]): Promise<Record<string, string>> => {
    const users: Array<AdminUserNames & { documentId: string }> = await strapi.db
      .query('admin::user')
      .findMany({
        select: ['documentId', 'username', 'firstname', 'lastname', 'email'],
        where: { documentId: { $in: documentIds } },
      });

    return users.reduce<Record<string, string>>((acc, user) => {
      acc[user.documentId] = getDisplayName(user);

      return acc;
    }, {});
  };

  const findApiTokenNames = async (documentIds: string[]): Promise<Record<string, string>> => {
    const tokens: Array<{ documentId: string; name: string }> = await strapi.db
      .query('admin::api-token')
      .findMany({
        select: ['documentId', 'name'],
        where: { documentId: { $in: documentIds } },
      });

    return tokens.reduce<Record<string, string>>((acc, token) => {
      acc[token.documentId] = token.name;

      return acc;
    }, {});
  };

  /**
   * @description
   * Creates a dictionary of the current author names, with one query per model
   */
  const getAuthorNameDictionary = async (
    authors: Array<StoredAuthorReference | null>
  ): Promise<AuthorNameDictionary> => {
    const idsByModel = authors.reduce<Record<string, Set<string>>>((acc, author) => {
      if (author?.id) {
        acc[author.model] = (acc[author.model] ?? new Set()).add(author.id);
      }

      return acc;
    }, {});

    const namesByModel = await Promise.all(
      Object.entries(idsByModel).map(
        async ([model, ids]) =>
          [model, await historyAuthors.findNames(model, Array.from(ids))] as const
      )
    );

    return Object.fromEntries(namesByModel);
  };

  /**
   *
   * @description
   * Gets the number of retention days defined on the license or configured by the user
   */
  const getRetentionDays = () => {
    const featureConfig = strapi.ee.features.get('cms-content-history');

    return computeRetentionDays(
      typeof featureConfig === 'object' ? featureConfig?.options?.retentionDays : undefined,
      strapi.config.get<number | null | undefined>('admin.history.retentionDays')
    );
  };

  const isContentApiHistoryEnabled = () =>
    strapi.config.get('admin.history.contentApi.enabled', true);

  const getVersionStatus = async (
    contentTypeUid: HistoryVersions.CreateHistoryVersion['contentType'],
    // With strict types, a document: the callers pass no `null`. Without, as on develop.
    document: Modules.Documents.AnyDocument | (Core.IsStrict extends true ? never : null)
  ) => {
    const documentMetadataService = strapi.plugin('content-manager').service('document-metadata');
    const meta = await documentMetadataService.getMetadata(contentTypeUid, document, {
      availableLocales: false,
    });

    return documentMetadataService.getStatus(document, meta.availableStatus);
  };

  /**
   * Lists all the fields of a component, excepts those that will be populated.
   * The goal is to exclude the ID, because when restoring a component,
   * referencing an ID for a component db row that was deleted creates an error.
   * So we never store component IDs to ensure they're re-created while restoring a version.
   */
  const getComponentFields = (componentUID: UID.Component): string[] => {
    return Object.entries(strapi.getModel(componentUID).attributes).reduce<string[]>(
      (fieldsAcc, [key, attribute]) => {
        if (!['relation', 'media', 'component', 'dynamiczone'].includes(attribute.type)) {
          fieldsAcc.push(key);
        }

        return fieldsAcc;
      },
      []
    );
  };

  /**
   * @description
   * Creates a populate object that looks for all the relations that need
   * to be saved in history, and populates only the fields needed to later retrieve the content.
   *
   * @param uid - The content type UID
   * @param useDatabaseSyntax - Whether to use the database syntax for populate, defaults to false
   */
  const getDeepPopulate = (uid: UID.Schema, useDatabaseSyntax = false) => {
    const model = strapi.getModel(uid);
    const attributes = Object.entries(model.attributes);
    const fieldSelector = useDatabaseSyntax ? 'select' : 'fields';

    return attributes.reduce((acc: any, [attributeName, attribute]) => {
      switch (attribute.type) {
        case 'relation': {
          // TODO: Support polymorphic relations
          const isMorphRelation = attribute.relation.toLowerCase().startsWith('morph');
          if (isMorphRelation) {
            break;
          }

          const isVisible = contentTypes.isVisibleAttribute(model, attributeName);
          if (isVisible) {
            acc[attributeName] = { [fieldSelector]: ['documentId', 'locale', 'publishedAt'] };
          }
          break;
        }

        case 'media': {
          acc[attributeName] = { [fieldSelector]: ['id'] };
          break;
        }

        case 'component': {
          const populate = getDeepPopulate(attribute.component);
          acc[attributeName] = {
            populate,
            [fieldSelector]: getComponentFields(attribute.component),
          };
          break;
        }

        case 'dynamiczone': {
          // Use fragments to populate the dynamic zone components
          const populatedComponents = (attribute.components || []).reduce(
            (acc: any, componentUID: UID.Component) => {
              acc[componentUID] = {
                populate: getDeepPopulate(componentUID),
                [fieldSelector]: getComponentFields(componentUID),
              };
              return acc;
            },
            {}
          );

          acc[attributeName] = { on: populatedComponents };
          break;
        }
        default:
          break;
      }

      return acc;
    }, {});
  };

  /**
   * @description
   * Builds a response object for relations containing the related data and a count of missing relations
   */
  const buildMediaResponse = async (values: { id: Data.ID }[]): Promise<RelationResponse> => {
    return (
      values
        // Until we implement proper pagination, limit relations to an arbitrary amount
        .slice(0, 25)
        .reduce(
          async (currentRelationDataPromise, entry) => {
            const currentRelationData = await currentRelationDataPromise;

            // Entry can be null if it's a toOne relation
            if (!entry) {
              return currentRelationData;
            }

            const relatedEntry = await strapi.db
              .query('plugin::upload.file')
              .findOne({ where: { id: entry.id } });

            if (relatedEntry) {
              currentRelationData.results.push(relatedEntry);
            } else {
              // The related content has been deleted
              currentRelationData.meta.missingCount += 1;
            }

            return currentRelationData;
          },
          Promise.resolve<RelationResponse>({
            results: [],
            meta: { missingCount: 0 },
          })
        )
    );
  };

  /**
   * @description
   * Builds a response object for media containing the media assets data and a count of missing media assets
   */
  const buildRelationReponse = async (
    values: {
      documentId: string;
      locale: string | null;
    }[],
    attributeSchema: Schema.Attribute.RelationWithTarget
  ): Promise<RelationResponse> => {
    return (
      values
        // Until we implement proper pagination, limit relations to an arbitrary amount
        .slice(0, 25)
        .reduce(
          async (currentRelationDataPromise, entry) => {
            const currentRelationData = await currentRelationDataPromise;

            // Entry can be null if it's a toOne relation
            if (!entry) {
              return currentRelationData;
            }
            const relatedEntry = await strapi
              .documents(attributeSchema.target)
              .findOne({ documentId: entry.documentId, locale: entry.locale || undefined });

            if (relatedEntry) {
              currentRelationData.results.push({
                ...relatedEntry,
                status: await getVersionStatus(attributeSchema.target, relatedEntry),
              });
            } else {
              // The related content has been deleted
              currentRelationData.meta.missingCount += 1;
            }

            return currentRelationData;
          },
          Promise.resolve<RelationResponse>({
            results: [],
            meta: { missingCount: 0 },
          })
        )
    );
  };

  const resolveAuthor = (
    { state }: RequestContext,
    source: HistoryVersionSource
  ): HistoryOrigin['author'] => {
    // An admin panel write is authored by the logged-in admin, whatever the admin strategy
    const isAdminPanel = source === 'admin-panel';
    const strategyName = isAdminPanel ? 'admin' : state.auth?.strategy?.name;
    const provider = strategyName ? historyAuthors.findProviderByStrategy(strategyName) : undefined;
    const recordId = provider?.getRecordId({
      credentials: state.auth?.credentials,
      user: state.user,
    });

    if (!provider || recordId === null || recordId === undefined) {
      return null;
    }

    return { type: provider.type, model: provider.model, entityId: recordId };
  };

  const resolveHistoryOrigin = (
    requestContext: RequestContext | undefined
  ): HistoryOrigin | null => {
    if (!requestContext) {
      return null;
    }

    const source = resolveSource(requestContext);

    if (source === null) {
      return null;
    }

    return { source, author: resolveAuthor(requestContext, source) };
  };

  return {
    getSchemaAttributesDiff,
    getRelationRestoreValue,
    getMediaRestoreValue,
    getDefaultLocale,
    isLocalizedContentType,
    getLocaleDictionary,
    findAuthorDocumentId,
    findAdminUserNames,
    findApiTokenNames,
    getAuthorNameDictionary,
    getRetentionDays,
    isContentApiHistoryEnabled,
    getVersionStatus,
    resolveHistoryOrigin,
    getDeepPopulate,
    buildMediaResponse,
    buildRelationReponse,
  };
};
