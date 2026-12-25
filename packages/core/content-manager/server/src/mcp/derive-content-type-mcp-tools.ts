import { z } from '@strapi/utils';
import type { Core, Modules, Struct, UID } from '@strapi/types';

import { ACTIONS } from '../services/permission-checker';

import type { ContentManagerModelForMcp, McpToolsBuildContext, DerivedTool } from './types';
import { slugifyUidForMcpToolName, describeTool, describeRequiredOnCreate } from './utils';
import {
  buildLocaleSchema,
  resolvePermittedLocaleSchema,
  getPermittedFields,
  isContentTypeLocalized,
  getSharedAttributeNames,
} from './permissions';
import {
  statusSchema,
  documentIdSchema,
  pageSchema,
  pageSizeSchema,
  buildDataSchema,
  buildSortSchema,
  buildFiltersSchema,
  buildFieldsSchema,
  buildPopulateSchema,
  buildDocumentOutputSchema,
  buildListOutputSchema,
  buildDeleteOutputSchema,
  getRequiredOnCreateFields,
} from './schemas';
import {
  createCollectionListHandler,
  createCollectionGetHandler,
  createCollectionCreateHandler,
  createCollectionUpdateHandler,
  createCollectionDeleteHandler,
  createCollectionPublishHandler,
  createCollectionUnpublishHandler,
  createCollectionDiscardDraftHandler,
  createSingleGetHandler,
  createSingleWriteHandler,
  createSingleDeleteHandler,
  createSinglePublishHandler,
  createSingleUnpublishHandler,
  createSingleDiscardDraftHandler,
} from './handlers';

// ---------------------------------------------------------------------------
// Public re-exports — backward compatibility with existing test imports
// ---------------------------------------------------------------------------
export type { ContentManagerModelForMcp };
export { slugifyUidForMcpToolName } from './utils';
export { buildSortSchema, buildFiltersSchema, buildDataSchema } from './schemas';
export { getComponentLeafPaths } from './permissions';

/**
 * Returns a bound `getModel` for nested-filter target resolution, or `undefined` when the
 * strapi instance does not expose one (keeps filters top-level-only, e.g. in unit tests).
 */
const resolveGetModel = (
  strapi: Core.Strapi
): ((uid: string) => { attributes?: Struct.SchemaAttributes } | undefined) | undefined =>
  typeof strapi.getModel === 'function'
    ? (strapi.getModel.bind(strapi) as (uid: string) => { attributes?: Struct.SchemaAttributes })
    : undefined;

/**
 * What the server requires when `update_*` / `write_*` creates, for the `data` description
 * (`describeRequiredOnCreate`): on a create with nothing to copy from (`requiredOnCreate`), and
 * on a localized model, on a create of a new locale, which may take the shared attributes from
 * an existing locale (`requiredOnNewLocale`). Computed once per model; each request filters it
 * by the token's permitted fields.
 */
const getRequiredOnCreate = (strapi: Core.Strapi, model: ContentManagerModelForMcp) => {
  const { attributes } = model;
  const shared = getSharedAttributeNames(strapi, model.uid);

  return {
    requiredOnCreate: getRequiredOnCreateFields(strapi, model, attributes),
    requiredOnNewLocale: isContentTypeLocalized(strapi, model.uid)
      ? getRequiredOnCreateFields(strapi, model, attributes, { exclude: shared })
      : undefined,
  };
};

/** Fields permitted by both sets; `null` stands for every field. */
const intersectPermittedFields = (
  a: Set<string> | null,
  b: Set<string> | null
): Set<string> | null => {
  if (a === null) return b;
  if (b === null) return a;
  return new Set([...a].filter((field) => b.has(field)));
};

// ---------------------------------------------------------------------------
// Collection-type tool-definition builder
// ---------------------------------------------------------------------------

/**
 * Derives the full set of `DerivedTool` definitions for a single collection-type model.
 * Produces list/get/create/update/delete tools, plus publish/unpublish/discard_draft
 * when draft-and-publish is enabled. Each tool's input/output schema is resolved
 * per-request so RBAC field and locale constraints are applied at call time.
 */
const buildCollectionTools = (
  strapi: Core.Strapi,
  model: ContentManagerModelForMcp,
  ctx: McpToolsBuildContext
): DerivedTool[] => {
  const uid = model.uid as UID.CollectionType;
  const slug = slugifyUidForMcpToolName(uid);
  const draftAndPublish = model.options?.draftAndPublish === true;
  const localized = isContentTypeLocalized(strapi, uid);
  const requiredOnCreate = getRequiredOnCreate(strapi, model);
  const { attributes } = model;
  const runtimeLocaleSchema = buildLocaleSchema(ctx.localeCodes, ctx.defaultLocale);

  const resolveReadFields = (context: Modules.MCP.McpHandlerContext) =>
    getPermittedFields(strapi, context.userAbility, ACTIONS.read, uid, attributes);

  const resolveReadOutputSchema = (context: Modules.MCP.McpHandlerContext) =>
    buildDocumentOutputSchema(attributes, resolveReadFields(context));

  const resolveListInputSchema = (context: Modules.MCP.McpHandlerContext) => {
    const readFields = resolveReadFields(context);
    const localeSchema = resolvePermittedLocaleSchema(
      strapi,
      context,
      ACTIONS.read,
      uid,
      ctx.localeCodes,
      ctx.defaultLocale,
      runtimeLocaleSchema
    );
    return z.object({
      locale: localeSchema,
      status: statusSchema,
      page: pageSchema,
      pageSize: pageSizeSchema,
      sort: buildSortSchema(attributes, readFields),
      filters: buildFiltersSchema(attributes, readFields, resolveGetModel(strapi)),
      fields: buildFieldsSchema(attributes, readFields),
      populate: buildPopulateSchema(attributes, readFields),
    });
  };

  const resolveGetInputSchema = (context: Modules.MCP.McpHandlerContext) => {
    const readFields = resolveReadFields(context);
    const localeSchema = resolvePermittedLocaleSchema(
      strapi,
      context,
      ACTIONS.read,
      uid,
      ctx.localeCodes,
      ctx.defaultLocale,
      runtimeLocaleSchema
    );
    return z.object({
      documentId: documentIdSchema,
      locale: localeSchema,
      status: statusSchema,
      fields: buildFieldsSchema(attributes, readFields),
      populate: buildPopulateSchema(attributes, readFields),
    });
  };

  const resolveCreateInputSchema = (context: Modules.MCP.McpHandlerContext) => {
    const writeFields = getPermittedFields(
      strapi,
      context.userAbility,
      ACTIONS.create,
      uid,
      attributes
    );
    const dataSchema = buildDataSchema(strapi, model, attributes, writeFields);
    const localeSchema = resolvePermittedLocaleSchema(
      strapi,
      context,
      ACTIONS.create,
      uid,
      ctx.localeCodes,
      ctx.defaultLocale,
      runtimeLocaleSchema
    );
    return z.object({ data: dataSchema, locale: localeSchema });
  };

  const resolveUpdateInputSchema = (context: Modules.MCP.McpHandlerContext) => {
    const writeFields = getPermittedFields(
      strapi,
      context.userAbility,
      ACTIONS.update,
      uid,
      attributes
    );
    // Updates are partial (REST/admin parity) — every attribute is optional. On a non-D&P
    // model, the new-locale branch in the handler creates+publishes, so required fields are
    // enforced late by the entity validator (see buildDataSchema's note).
    const dataSchema = buildDataSchema(strapi, model, attributes, writeFields, {
      operation: 'update',
      // A new locale goes through `sanitizeCreateInput`, so the list names only the fields this
      // token may both send here (update) and create.
      note: describeRequiredOnCreate({
        operation: 'update',
        draftAndPublish,
        localized,
        ...requiredOnCreate,
        permittedFields: intersectPermittedFields(
          writeFields,
          getPermittedFields(strapi, context.userAbility, ACTIONS.create, uid, attributes)
        ),
      }),
    });
    const localeSchema = resolvePermittedLocaleSchema(
      strapi,
      context,
      ACTIONS.update,
      uid,
      ctx.localeCodes,
      ctx.defaultLocale,
      runtimeLocaleSchema
    );
    return z.object({
      documentId: documentIdSchema,
      data: dataSchema,
      locale: localeSchema,
    });
  };

  const resolveDeleteInputSchema = (context: Modules.MCP.McpHandlerContext) => {
    const localeSchema = resolvePermittedLocaleSchema(
      strapi,
      context,
      ACTIONS.delete,
      uid,
      ctx.localeCodes,
      ctx.defaultLocale,
      runtimeLocaleSchema
    );
    return z.object({
      documentId: documentIdSchema,
      locale: localeSchema,
    });
  };

  const resolvePublishInputSchema = (context: Modules.MCP.McpHandlerContext) => {
    const localeSchema = resolvePermittedLocaleSchema(
      strapi,
      context,
      ACTIONS.publish,
      uid,
      ctx.localeCodes,
      ctx.defaultLocale,
      runtimeLocaleSchema
    );
    return z.object({
      documentId: documentIdSchema,
      locale: localeSchema,
    });
  };

  const resolveUnpublishInputSchema = (context: Modules.MCP.McpHandlerContext) => {
    const localeSchema = resolvePermittedLocaleSchema(
      strapi,
      context,
      ACTIONS.unpublish,
      uid,
      ctx.localeCodes,
      ctx.defaultLocale,
      runtimeLocaleSchema
    );
    return z.object({
      documentId: documentIdSchema,
      locale: localeSchema,
      discardDraft: z.boolean().optional().describe('Also discard the draft when unpublishing.'),
    });
  };

  const resolveDiscardDraftInputSchema = (context: Modules.MCP.McpHandlerContext) => {
    const localeSchema = resolvePermittedLocaleSchema(
      strapi,
      context,
      ACTIONS.discard,
      uid,
      ctx.localeCodes,
      ctx.defaultLocale,
      runtimeLocaleSchema
    );
    return z.object({
      documentId: documentIdSchema,
      locale: localeSchema,
    });
  };

  const tools: DerivedTool[] = [
    {
      name: `list_${slug}`,
      telemetry: { source: 'content-manager', name: 'list' },
      ...describeTool({ apiID: model.apiID, uid, operation: 'list' }),
      auth: { policies: [{ action: ACTIONS.read, subject: uid }] },
      resolveInputSchema: resolveListInputSchema,
      resolveOutputSchema: (context) =>
        buildListOutputSchema(attributes, resolveReadFields(context)),
      createHandler: createCollectionListHandler(uid),
    },
    {
      name: `get_${slug}`,
      telemetry: { source: 'content-manager', name: 'get' },
      ...describeTool({ apiID: model.apiID, uid, operation: 'get' }),
      auth: { policies: [{ action: ACTIONS.read, subject: uid }] },
      resolveInputSchema: resolveGetInputSchema,
      resolveOutputSchema: resolveReadOutputSchema,
      createHandler: createCollectionGetHandler(uid),
    },
    {
      name: `create_${slug}`,
      telemetry: { source: 'content-manager', name: 'create' },
      ...describeTool({ apiID: model.apiID, uid, operation: 'create' }),
      auth: { policies: [{ action: ACTIONS.create, subject: uid }] },
      resolveInputSchema: resolveCreateInputSchema,
      resolveOutputSchema: resolveReadOutputSchema,
      createHandler: createCollectionCreateHandler(uid),
    },
    {
      name: `update_${slug}`,
      telemetry: { source: 'content-manager', name: 'update' },
      ...describeTool({
        apiID: model.apiID,
        uid,
        operation: 'update',
        draftAndPublish,
        localized,
      }),
      auth: { policies: [{ action: ACTIONS.update, subject: uid }] },
      resolveInputSchema: resolveUpdateInputSchema,
      resolveOutputSchema: resolveReadOutputSchema,
      createHandler: createCollectionUpdateHandler(uid),
    },
    {
      name: `delete_${slug}`,
      telemetry: { source: 'content-manager', name: 'delete' },
      ...describeTool({ apiID: model.apiID, uid, operation: 'delete' }),
      auth: { policies: [{ action: ACTIONS.delete, subject: uid }] },
      resolveInputSchema: resolveDeleteInputSchema,
      resolveOutputSchema: (context) =>
        buildDeleteOutputSchema(attributes, resolveReadFields(context)),
      createHandler: createCollectionDeleteHandler(uid),
    },
  ];

  if (draftAndPublish === true) {
    tools.push(
      {
        name: `publish_${slug}`,
        telemetry: { source: 'content-manager', name: 'publish' },
        ...describeTool({ apiID: model.apiID, uid, operation: 'publish' }),
        auth: { policies: [{ action: ACTIONS.publish, subject: uid }] },
        resolveInputSchema: resolvePublishInputSchema,
        resolveOutputSchema: resolveReadOutputSchema,
        createHandler: createCollectionPublishHandler(uid),
      },
      {
        name: `unpublish_${slug}`,
        telemetry: { source: 'content-manager', name: 'unpublish' },
        ...describeTool({ apiID: model.apiID, uid, operation: 'unpublish' }),
        auth: { policies: [{ action: ACTIONS.unpublish, subject: uid }] },
        resolveInputSchema: resolveUnpublishInputSchema,
        resolveOutputSchema: resolveReadOutputSchema,
        createHandler: createCollectionUnpublishHandler(uid),
      },
      {
        name: `discard_${slug}_draft`,
        telemetry: { source: 'content-manager', name: 'discard_draft' },
        ...describeTool({ apiID: model.apiID, uid, operation: 'discard_draft' }),
        auth: { policies: [{ action: ACTIONS.discard, subject: uid }] },
        resolveInputSchema: resolveDiscardDraftInputSchema,
        resolveOutputSchema: resolveReadOutputSchema,
        createHandler: createCollectionDiscardDraftHandler(uid),
      }
    );
  }

  return tools;
};

// ---------------------------------------------------------------------------
// Single-type tool-definition builder
// ---------------------------------------------------------------------------

/**
 * Derives the full set of `DerivedTool` definitions for a single single-type model.
 * Produces get/write/delete tools, plus publish/unpublish/discard_draft when
 * draft-and-publish is enabled. Each tool's input/output schema is resolved
 * per-request so RBAC field and locale constraints are applied at call time.
 */
const buildSingleTypeTools = (
  strapi: Core.Strapi,
  model: ContentManagerModelForMcp,
  ctx: McpToolsBuildContext
): DerivedTool[] => {
  const uid = model.uid as UID.SingleType;
  const slug = slugifyUidForMcpToolName(uid);
  const draftAndPublish = model.options?.draftAndPublish === true;
  const localized = isContentTypeLocalized(strapi, uid);
  const requiredOnCreate = getRequiredOnCreate(strapi, model);
  const { attributes } = model;
  const runtimeLocaleSchema = buildLocaleSchema(ctx.localeCodes, ctx.defaultLocale);

  const resolveReadFields = (context: Modules.MCP.McpHandlerContext) =>
    getPermittedFields(strapi, context.userAbility, ACTIONS.read, uid, attributes);

  const resolveReadOutputSchema = (context: Modules.MCP.McpHandlerContext) =>
    buildDocumentOutputSchema(attributes, resolveReadFields(context));

  const resolveGetInputSchema = (context: Modules.MCP.McpHandlerContext) => {
    const readFields = resolveReadFields(context);
    const localeSchema = resolvePermittedLocaleSchema(
      strapi,
      context,
      ACTIONS.read,
      uid,
      ctx.localeCodes,
      ctx.defaultLocale,
      runtimeLocaleSchema
    );
    return z.object({
      locale: localeSchema,
      status: statusSchema,
      fields: buildFieldsSchema(attributes, readFields),
      populate: buildPopulateSchema(attributes, readFields),
    });
  };

  const resolveWriteInputSchema = (context: Modules.MCP.McpHandlerContext) => {
    const createFields = getPermittedFields(
      strapi,
      context.userAbility,
      ACTIONS.create,
      uid,
      attributes
    );
    const updateFields = getPermittedFields(
      strapi,
      context.userAbility,
      ACTIONS.update,
      uid,
      attributes
    );
    // null means all fields permitted; union of null with anything is null (all permitted)
    const writeFields: Set<string> | null =
      createFields === null || updateFields === null
        ? null
        : new Set([...createFields, ...updateFields]);
    // Single-type write is an upsert; treat as partial for update parity (REST updates are
    // partial). On a non-D&P model the first write creates+publishes, so required fields are
    // enforced late by the entity validator (see buildDataSchema's note).
    // The required-on-create list is for the call that creates, so it names only the fields
    // this token may create.
    const dataSchema = buildDataSchema(strapi, model, attributes, writeFields, {
      operation: 'update',
      note: describeRequiredOnCreate({
        operation: 'write',
        draftAndPublish,
        localized,
        ...requiredOnCreate,
        permittedFields: createFields,
      }),
    });
    const localeSchema = resolvePermittedLocaleSchema(
      strapi,
      context,
      ACTIONS.update,
      uid,
      ctx.localeCodes,
      ctx.defaultLocale,
      runtimeLocaleSchema
    );
    return z.object({ data: dataSchema, locale: localeSchema });
  };

  const resolveDeleteInputSchema = (context: Modules.MCP.McpHandlerContext) => {
    const localeSchema = resolvePermittedLocaleSchema(
      strapi,
      context,
      ACTIONS.delete,
      uid,
      ctx.localeCodes,
      ctx.defaultLocale,
      runtimeLocaleSchema
    );
    return z.object({
      locale: localeSchema,
    });
  };

  const resolvePublishInputSchema = (context: Modules.MCP.McpHandlerContext) => {
    const localeSchema = resolvePermittedLocaleSchema(
      strapi,
      context,
      ACTIONS.publish,
      uid,
      ctx.localeCodes,
      ctx.defaultLocale,
      runtimeLocaleSchema
    );
    return z.object({
      locale: localeSchema,
    });
  };

  const resolveUnpublishInputSchema = (context: Modules.MCP.McpHandlerContext) => {
    const localeSchema = resolvePermittedLocaleSchema(
      strapi,
      context,
      ACTIONS.unpublish,
      uid,
      ctx.localeCodes,
      ctx.defaultLocale,
      runtimeLocaleSchema
    );
    return z.object({
      locale: localeSchema,
      discardDraft: z.boolean().optional().describe('Also discard the draft when unpublishing.'),
    });
  };

  const resolveDiscardDraftInputSchema = (context: Modules.MCP.McpHandlerContext) => {
    const localeSchema = resolvePermittedLocaleSchema(
      strapi,
      context,
      ACTIONS.discard,
      uid,
      ctx.localeCodes,
      ctx.defaultLocale,
      runtimeLocaleSchema
    );
    return z.object({
      locale: localeSchema,
    });
  };

  const tools: DerivedTool[] = [
    {
      name: `get_${slug}`,
      telemetry: { source: 'content-manager', name: 'get' },
      ...describeTool({ apiID: model.apiID, uid, operation: 'get' }),
      auth: { policies: [{ action: ACTIONS.read, subject: uid }] },
      resolveInputSchema: resolveGetInputSchema,
      resolveOutputSchema: resolveReadOutputSchema,
      createHandler: createSingleGetHandler(uid),
    },
    {
      name: `write_${slug}`,
      telemetry: { source: 'content-manager', name: 'write' },
      ...describeTool({
        apiID: model.apiID,
        uid,
        operation: 'write',
        draftAndPublish,
        localized,
      }),
      auth: {
        policies: [
          { action: ACTIONS.create, subject: uid },
          { action: ACTIONS.update, subject: uid },
        ],
      },
      resolveInputSchema: resolveWriteInputSchema,
      resolveOutputSchema: resolveReadOutputSchema,
      createHandler: createSingleWriteHandler(uid),
    },
    {
      name: `delete_${slug}`,
      telemetry: { source: 'content-manager', name: 'delete' },
      ...describeTool({ apiID: model.apiID, uid, operation: 'delete' }),
      auth: { policies: [{ action: ACTIONS.delete, subject: uid }] },
      resolveInputSchema: resolveDeleteInputSchema,
      resolveOutputSchema: (context) =>
        buildDeleteOutputSchema(attributes, resolveReadFields(context)),
      createHandler: createSingleDeleteHandler(uid),
    },
  ];

  if (draftAndPublish === true) {
    tools.push(
      {
        name: `publish_${slug}`,
        telemetry: { source: 'content-manager', name: 'publish' },
        ...describeTool({ apiID: model.apiID, uid, operation: 'publish' }),
        auth: { policies: [{ action: ACTIONS.publish, subject: uid }] },
        resolveInputSchema: resolvePublishInputSchema,
        resolveOutputSchema: resolveReadOutputSchema,
        createHandler: createSinglePublishHandler(uid),
      },
      {
        name: `unpublish_${slug}`,
        telemetry: { source: 'content-manager', name: 'unpublish' },
        ...describeTool({ apiID: model.apiID, uid, operation: 'unpublish' }),
        auth: { policies: [{ action: ACTIONS.unpublish, subject: uid }] },
        resolveInputSchema: resolveUnpublishInputSchema,
        resolveOutputSchema: resolveReadOutputSchema,
        createHandler: createSingleUnpublishHandler(uid),
      },
      {
        name: `discard_${slug}_draft`,
        telemetry: { source: 'content-manager', name: 'discard_draft' },
        ...describeTool({ apiID: model.apiID, uid, operation: 'discard_draft' }),
        auth: { policies: [{ action: ACTIONS.discard, subject: uid }] },
        resolveInputSchema: resolveDiscardDraftInputSchema,
        resolveOutputSchema: resolveReadOutputSchema,
        createHandler: createSingleDiscardDraftHandler(uid),
      }
    );
  }

  return tools;
};

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

/**
 * Builds MCP tool definitions for displayed content-manager models.
 * Visibility is enforced separately via static auth on each tool and MCP session capability sync.
 */
export const deriveDisplayedContentTypeMcpToolDefinitions = (
  strapi: Core.Strapi,
  models: ContentManagerModelForMcp[],
  ctx: McpToolsBuildContext = { localeCodes: null, defaultLocale: null }
): DerivedTool[] => {
  const tools: DerivedTool[] = [];

  for (const model of models) {
    if (model.kind === 'collectionType') {
      tools.push(...buildCollectionTools(strapi, model, ctx));
    } else if (model.kind === 'singleType') {
      tools.push(...buildSingleTypeTools(strapi, model, ctx));
    }
  }

  return tools;
};
