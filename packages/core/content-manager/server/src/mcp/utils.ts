import { merge, omit } from 'lodash';
import type { Modules, Struct, UID } from '@strapi/types';

import { getService } from '../utils';
import { formatDocumentWithMetadata } from '../controllers/utils/metadata';
import { AVAILABLE_STATUS_SCALAR_FIELDS } from '../services/document-metadata';
import type { GetMetadataOptions } from '../services/document-metadata';
import { shapeRelationsForMcp } from './sanitizers/shape-relations';
import type { ShapeRelationsOptions, InlineRelationResolver } from './sanitizers/shape-relations';
import { getPopulatableAttributeKeys } from './schemas/query-schema';
import type { InlinePathMatcher } from './schemas/query-schema';
import { getProjectableAttributeKeys } from './schemas/sort-schema';
import type { RequiredOnCreate } from './schemas';

/**
 * Converts a Strapi content-type UID into a safe MCP tool-name segment.
 * `api::article.article` → `article`; `api::writer.editor` → `writer_editor` (the api name and the
 * content-type name differ, so both are kept to stay unique within the api);
 * `plugin::i18n.locale` → `plugin-i18n_locale`.
 */
export const slugifyUidForMcpToolName = (uid: string): string => {
  const [namespace, modelName] = uid.split('::');
  const parts = modelName.split('.').map((part) => part.toLowerCase());

  if (namespace === 'api') {
    return parts[0] === parts[1] ? parts[0] : parts.join('_');
  }

  return `${namespace.toLowerCase()}-${parts.join('_')}`;
};

type McpPermissionChecker = {
  sanitizeOutput: (doc: unknown) => Promise<Record<string, unknown>>;
};

/**
 * Output chokepoint for MCP handlers returning `{ data, meta }`.
 * Order matters — calculate, then strip:
 * 1. permission-based sanitization,
 * 2. formatDocumentWithMetadata — computes `data.status` and `localizations[].status`
 *    from `publishedAt`/`updatedAt`, which relation shaping removes,
 * 3. relation shaping on the formatted `data` (identity-only relations; the
 *    freshly-computed `localizations[].status` survives via RelationIdentity).
 *
 * Handlers that do NOT attach metadata (delete, list) compose
 * `permissionChecker.sanitizeOutput` + `shapeRelationsForMcp` directly instead.
 */
export const sanitizeFormatShape = async (
  permissionChecker: McpPermissionChecker,
  uid: UID.ContentType,
  doc: unknown,
  opts?: GetMetadataOptions,
  inlineOptions?: ShapeRelationsOptions
): Promise<Record<string, unknown>> => {
  const sanitized = await permissionChecker.sanitizeOutput(doc);
  const formatted = await formatDocumentWithMetadata(
    permissionChecker,
    uid,
    sanitized as unknown as Parameters<typeof formatDocumentWithMetadata>[2],
    opts
  );

  if (formatted.data === null || formatted.data === undefined) {
    return formatted;
  }

  const shapedData = await shapeRelationsForMcp(
    uid,
    formatted.data as Record<string, unknown>,
    inlineOptions
  );
  return { ...formatted, data: shapedData };
};

// ---------------------------------------------------------------------------
// Relation inlining (opt-in via `populate`) — RBAC-safe
// ---------------------------------------------------------------------------

type InlinePermissionChecker = {
  cannot: { read: (entity?: unknown) => boolean };
  sanitizeOutput: (doc: unknown) => Promise<Record<string, unknown>>;
};

/**
 * Builds an {@link InlineRelationResolver} that sanitizes each inlined related entry
 * against the RELATED content type's own read permissions. Per-request memoized by
 * target UID. Returns `null` (→ identity stub) when the caller cannot read the target
 * type/entry, or when the target is an admin user (out of scope).
 */
export const createInlineRelationResolver = (
  context: Modules.MCP.McpHandlerContext
): InlineRelationResolver => {
  const cache = new Map<string, InlinePermissionChecker | null>();

  return async (targetUid, entry) => {
    if (targetUid === 'admin::user') {
      return null;
    }

    let checker = cache.get(targetUid);
    if (checker === undefined) {
      try {
        checker = getService('permission-checker').create({
          userAbility: context.userAbility,
          model: targetUid,
        }) as InlinePermissionChecker;
      } catch {
        checker = null;
      }
      cache.set(targetUid, checker);
    }

    if (checker === null) {
      return null;
    }

    // Type-level then entity-level read check — mirrors HTTP controller behavior.
    if (checker.cannot.read() === true || checker.cannot.read(entry) === true) {
      return null;
    }

    return checker.sanitizeOutput(entry);
  };
};

/**
 * Builds the {@link ShapeRelationsOptions} for a read handler from a populate-derived
 * inline-path matcher, or `undefined` when nothing was opted into inlining (preserving the
 * default identity-stub behavior).
 */
export const buildInlineOptions = (
  matcher: InlinePathMatcher,
  context: Modules.MCP.McpHandlerContext
): ShapeRelationsOptions | undefined => {
  if (matcher.hasAny === false) {
    return undefined;
  }
  return {
    shouldInline: matcher.shouldInline,
    inlineRelation: createInlineRelationResolver(context),
  };
};

// ---------------------------------------------------------------------------
// Explicit populate composition
// ---------------------------------------------------------------------------

/**
 * Composes a sanitized, caller-provided `populate` value (querystring notation: `"*"`,
 * `string[]`, or an object) with a fixed override (e.g. the localizations restriction),
 * so explicit populate reaches the Document Service unchanged instead of being dropped.
 * The override always wins for overlapping keys.
 */
export const composePopulate = (populate: unknown, override: Record<string, unknown>): unknown => {
  if (Object.keys(override).length === 0) {
    return populate;
  }
  if (populate === undefined) {
    return override;
  }
  if (populate === '*') {
    return { '*': true, ...override };
  }
  if (Array.isArray(populate)) {
    return { ...Object.fromEntries(populate.map((key) => [key, true])), ...override };
  }
  if (typeof populate === 'object' && populate !== null) {
    return { ...(populate as Record<string, unknown>), ...override };
  }
  return populate;
};

/**
 * Turns a populate value in querystring notation (`"*"`, `string[]` or an object) into its
 * object form, so it can be merged with another populate object. `"*"` expands to every
 * populatable attribute, one level deep.
 */
const toPopulateObject = (
  populate: unknown,
  attributes: Struct.SchemaAttributes
): Record<string, unknown> => {
  if (populate === '*') {
    return Object.fromEntries(getPopulatableAttributeKeys(attributes).map((key) => [key, true]));
  }
  if (Array.isArray(populate)) {
    return Object.fromEntries(populate.map((key) => [key, true]));
  }
  if (typeof populate === 'object' && populate !== null) {
    return populate as Record<string, unknown>;
  }
  return {};
};

/**
 * Adds to an explicit `populate` the relations the read permission conditions filter on, so
 * the entity-level `permissionChecker.cannot.read(entity)` check sees them. For example
 * `admin::is-creator` matches `createdBy.id`: without `createdBy` loaded, a creator is denied
 * its own document. The permission query carries the conditions as filters, and
 * `populateFromQuery` turns them into populate, as the HTTP controllers do.
 *
 * Returns the populate to send and the top-level keys only the check needed, which
 * {@link trimToRequest} strips from the output so the response matches the request.
 */
export const withConditionPopulate = async (
  uid: UID.ContentType,
  attributes: Struct.SchemaAttributes,
  permissionQuery: object,
  populate: unknown
): Promise<{ populate: unknown; conditionKeys: string[] }> => {
  const conditionPopulate =
    ((await getService('populate-builder')(uid).populateFromQuery(permissionQuery).build()) as
      Record<string, unknown> | undefined) ?? {};

  if (Object.keys(conditionPopulate).length === 0) {
    return { populate, conditionKeys: [] };
  }

  const requested = toPopulateObject(populate, attributes);
  const conditionKeys = Object.keys(conditionPopulate).filter((key) => !(key in requested));

  // The requested populate wins where both name the same attribute.
  return { populate: merge({}, conditionPopulate, requested), conditionKeys };
};

/**
 * Adds the scalar fields the status and metadata logic reads (`publishedAt`, `updatedAt`, …)
 * to an explicit `fields` list. Without them a published-then-edited document comes back
 * without `publishedAt`/`updatedAt` and is reported as a draft. {@link trimToRequest} strips
 * the ones the caller did not ask for once the status is computed.
 */
export const withMetadataFields = (fields: unknown): unknown =>
  Array.isArray(fields) ? [...new Set([...fields, ...AVAILABLE_STATUS_SCALAR_FIELDS])] : fields;

/** Keys a read response keeps whatever `fields` asks for. */
const ALWAYS_RETURNED_KEYS = new Set(['id', 'documentId', 'status']);

/**
 * Brings a read result back to what the caller asked for, once status and metadata are
 * computed: removes the keys only the permission check needed (`conditionKeys`) and, when
 * `fields` is an explicit list, every scalar field outside it (including the metadata fields
 * {@link withMetadataFields} added).
 */
export const trimToRequest = (
  doc: Record<string, unknown>,
  {
    attributes,
    fields,
    conditionKeys = [],
  }: { attributes: Struct.SchemaAttributes; fields?: unknown; conditionKeys?: string[] }
): Record<string, unknown> => {
  const strip = new Set(conditionKeys);

  if (Array.isArray(fields)) {
    const requested = new Set<unknown>(fields);
    const scalarKeys = [
      ...getProjectableAttributeKeys(attributes),
      ...AVAILABLE_STATUS_SCALAR_FIELDS,
    ];
    for (const key of scalarKeys) {
      if (requested.has(key) === false && ALWAYS_RETURNED_KEYS.has(key) === false) {
        strip.add(key);
      }
    }
  }

  return strip.size === 0 ? doc : omit(doc, [...strip]);
};

/** Wraps a plain object into the dual-representation MCP tool return value (text + structuredContent). */
export const ok = (
  structuredContent: Record<string, unknown>
): Modules.MCP.McpToolHandlerReturn => ({
  content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
  structuredContent,
});

const hasRequired = (required: RequiredOnCreate | undefined): required is RequiredOnCreate =>
  required !== undefined && (required.fields.length > 0 || required.nested.length > 0);

/** Lists the top-level fields, then the paths nested in components. */
const listRequired = ({ fields, nested }: RequiredOnCreate): string => {
  const parts: string[] = [];

  if (fields.length > 0) {
    parts.push(fields.join(', '));
  }

  if (nested.length > 0) {
    const legend = nested.some((path) => path.includes('['))
      ? ' ("[]" is any list entry, "[uid]" a dynamic-zone entry of that component)'
      : '';
    parts.push(`inside a component you send, ${nested.join(', ')}${legend}`);
  }

  return parts.join('; and ');
};

/**
 * One sentence stating the late check of a create, for `subject` ("a write that creates a new
 * locale", ...).
 *
 * - Without draft & publish the create is published, so every required field is enforced.
 * - With draft & publish the create is a draft, which skips required scalars and single
 *   components, but not required repeatable components and dynamic zones: the entity validator
 *   requires their key on every create (see `applyAggregateRequired`), at the top level and
 *   inside any component sent.
 */
const requiredOnCreateSentence = (
  draftAndPublish: boolean,
  subject: string,
  required: RequiredOnCreate
): string => {
  const list = listRequired(required);

  return draftAndPublish
    ? ` ${subject.charAt(0).toUpperCase()}${subject.slice(1)} saves a draft, but the server` +
        ' still requires these repeatable components and dynamic zones on it, although this' +
        ` schema marks them optional: ${list}. Send an empty list if there is nothing to put in` +
        ' them yet.'
    : ` This content type has no draft & publish, so ${subject} is published immediately:` +
        ` the server requires these fields on that create, although this schema marks them` +
        ` optional: ${list}.`;
};

/** The top-level attribute a nested path sits under (`seo.links` and `rows[].links` → its key). */
const topLevelKey = (path: string): string => path.split(/[.[]/, 1)[0];

/**
 * Keeps only what a token may write: top-level fields in `permittedFields`, and nested paths
 * whose top-level attribute is in it. `null` means every field is permitted.
 */
const filterRequired = (
  required: RequiredOnCreate | undefined,
  permittedFields: Set<string> | null | undefined
): RequiredOnCreate | undefined => {
  if (required === undefined || permittedFields === null || permittedFields === undefined) {
    return required;
  }
  return {
    fields: required.fields.filter((field) => permittedFields.has(field)),
    nested: required.nested.filter((path) => permittedFields.has(topLevelKey(path))),
  };
};

/**
 * Note appended to the `data` field of `update_*` / `write_*` when the server requires fields
 * on a create that the input schema marks optional.
 *
 * It sits on the `data` field, not in the tool description, because the field names depend on
 * the token: the input schema is resolved per token, while the tool description is static and
 * would name fields the token cannot write. The lists are filtered by `permittedFields`.
 *
 * Both tools can reach a *create* on the server — `update_*` creates a missing locale
 * (`collection-handlers.ts`), and `write_*` creates its single type on first write, or a
 * missing locale (`single-type-handlers.ts`). Their input schema is partial (REST/admin update
 * parity) and is resolved per tool, before the request, so it cannot know whether a given call
 * will update an existing version or create a new one. The entity validator then checks the
 * create *after* this schema has accepted the payload, and a missing field fails as a tool
 * result rather than a schema error.
 *
 * A new locale is not checked like a first write: the Document Service may first take the
 * shared (non-localized) fields from an existing locale (`copyNonLocalizedFields`), so the note
 * names only the localized ones (`requiredOnNewLocale`); a shared one still missing can still fail
 * the call. A first write has nothing to take them from (`requiredOnCreate`).
 *
 * `tools/list` is the only thing an agent sees, so the late check is stated there, with the
 * fields it applies to (`getRequiredOnCreateFields`).
 */
export const describeRequiredOnCreate = (params: {
  operation: string;
  draftAndPublish: boolean;
  localized: boolean;
  requiredOnCreate?: RequiredOnCreate;
  requiredOnNewLocale?: RequiredOnCreate;
  /** The fields the `data` schema offers this token; `null` or omitted for all of them. */
  permittedFields?: Set<string> | null;
}): string => {
  const { operation, draftAndPublish, localized, permittedFields } = params;
  const requiredOnCreate = filterRequired(params.requiredOnCreate, permittedFields);
  const requiredOnNewLocale = filterRequired(params.requiredOnNewLocale, permittedFields);

  // A collection type only creates a new locale of an existing document.
  if (operation === 'update') {
    if (localized) {
      return hasRequired(requiredOnNewLocale)
        ? requiredOnCreateSentence(
            draftAndPublish,
            'a write that creates a new locale',
            requiredOnNewLocale
          )
        : '';
    }

    // Not localized: the document already exists and always has a version, so `update_*`
    // never creates, and a note would only invite an agent to send empty lists that delete
    // the stored items.
    return '';
  }

  // A single type creates on its first write, and on a localized model for a new locale too.
  // The new-locale list is a subset of the first-write one, so it is empty when that one is.
  if (!hasRequired(requiredOnCreate)) {
    return '';
  }

  const firstWrite = requiredOnCreateSentence(
    draftAndPublish,
    'the first write of this single type',
    requiredOnCreate
  );

  if (!localized) {
    return firstWrite;
  }

  // Loose on purpose: what a new locale still needs depends on the existing locale it may be
  // filled from, so this names the localized fields and the conditional nested paths, nothing more.
  const newLocale = hasRequired(requiredOnNewLocale)
    ? ' A write that creates a new locale may fill shared fields from an existing locale, and' +
      ` otherwise needs: ${listRequired(requiredOnNewLocale)}.`
    : ' A write that creates a new locale may fill shared fields from an existing locale instead.';

  return `${firstWrite}${newLocale}`;
};

/**
 * Note appended to `update`/`write` on a localized model.
 *
 * When `update_*` or `write_*` creates a locale that does not exist yet, the Document Service
 * may take shared (non-localized) attributes from an existing locale before validating
 * (`document-service/repository.ts` → `copyNonLocalizedFields` → i18n
 * `fillNonLocalizedAttributes`, which holds the rules), and the i18n sync then writes the shared
 * values to every other locale. The rules depend on the attribute type and on what the other
 * locale holds, so the note states only what is always true and points the agent to `get_*`.
 *
 * The note also says that component ids only apply to an existing locale: the handlers reject
 * them on a create (`assertNoComponentIdsOnCreate`).
 */
const LOCALIZED_NEW_LOCALE_NOTE =
  ' When this creates a locale that does not exist yet, shared (non-localized) fields may be' +
  ' taken from an existing locale of the same document, and a shared value you send is written' +
  ' to every locale; read the result back with get_* to see what was stored. If the server' +
  ' still requires a missing field, the call fails with a validation error. Component "id"s' +
  ' only apply to a locale that already exists: send components without "id" when creating' +
  ' one.';

/**
 * Sentence on `update_*` / `write_*` when the call can create a version: it points to the `data`
 * field, which names the required fields for the token (`describeRequiredOnCreate`). The tool
 * description is static, so it names none.
 */
const CREATE_POINTER_NOTE =
  ' When this call creates a new version (a new locale, or the first write of a single type),' +
  ' the server may require fields this schema marks optional: the "data" field description' +
  ' names any that you can write.';

/**
 * Generates the `title` and `description` metadata for a derived MCP tool.
 * Appends operation-specific notes for write/publish/unpublish/discard_draft operations, on
 * update/write that can create a pointer to the `data` field (see `CREATE_POINTER_NOTE`), and on
 * a localized model the new-locale note for update/write (see `LOCALIZED_NEW_LOCALE_NOTE`).
 */
export const describeTool = (params: {
  apiID: string;
  uid: string;
  operation: string;
  draftAndPublish?: boolean;
  localized?: boolean;
}): { title: string; description: string } => {
  const { apiID, uid, operation, localized } = params;
  const operationNoteByType: Partial<Record<string, string>> = {
    list:
      ' Relations are returned as { documentId } stubs by default; nested sub-fields inside' +
      ' components/relations may be omitted (absent, not null) at the shallow default depth.' +
      ' Use "fields" to pick scalar fields and "populate" to inline related entries as deep as' +
      ' the spec asks (each RBAC-checked against its related type). "filters" supports' +
      ' logical/field operators and one-level-deep component fields.',
    get:
      ' Relations are returned as { documentId } stubs by default. Use "populate" to inline' +
      ' related entries as deep as the spec asks (e.g. { author: { populate: ["avatar"] } }' +
      ' inlines author and author.avatar; each RBAC-checked against its related type) and' +
      ' "fields" to pick scalar fields.',
    write:
      ' Creates or updates the single-type document. If no document exists, creates one; otherwise updates the existing draft.',
    publish:
      ' Operates on an existing document by documentId and may return a different numeric id for the published version row.',
    unpublish:
      ' Operates on an existing document by documentId and may return a different numeric id for the draft version row.',
    discard_draft:
      ' Operates on an existing document by documentId; treat documentId as the stable identity.',
  };

  const canCreate = operation === 'update' || operation === 'write';

  // `write_*` can always create; `update_*` only creates a new locale of a localized model.
  const createNote =
    operation === 'write' || (operation === 'update' && localized === true)
      ? CREATE_POINTER_NOTE
      : '';

  const newLocaleNote = canCreate && localized === true ? LOCALIZED_NEW_LOCALE_NOTE : '';

  return {
    title: `Content: ${apiID} — ${operation}`,
    description: `Content-manager ${operation} for ${uid}.${operationNoteByType[operation] ?? ''}${createNote}${newLocaleNote}`,
  };
};
