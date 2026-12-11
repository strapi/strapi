import type { Modules, UID } from '@strapi/types';

import { formatDocumentWithMetadata } from '../controllers/utils/metadata';
import type { GetMetadataOptions } from '../services/document-metadata';
import { shapeRelationsForMcp } from './sanitizers/shape-relations';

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
  opts?: GetMetadataOptions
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

  const shapedData = await shapeRelationsForMcp(uid, formatted.data as Record<string, unknown>);
  return { ...formatted, data: shapedData };
};

/** Wraps a plain object into the dual-representation MCP tool return value (text + structuredContent). */
export const ok = (
  structuredContent: Record<string, unknown>
): Modules.MCP.McpToolHandlerReturn => ({
  content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
  structuredContent,
});

/** What the server requires on a create that the `update_*` / `write_*` schema marks optional. */
type RequiredOnCreate = { fields: string[]; nested: string[] };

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

/**
 * Note appended to `update`/`write` when the server requires fields on a create that this
 * tool's input schema marks optional.
 *
 * Both tools can reach a *create* on the server — `update_*` creates a missing locale
 * (`collection-handlers.ts`), and `write_*` creates its single type on first write, or a
 * missing locale (`single-type-handlers.ts`). Their input schema is partial (REST/admin update
 * parity) and is resolved per tool, before the request, so it cannot know whether a given call
 * will update an existing version or create a new one. The entity validator then checks the
 * create *after* this schema has accepted the payload, and a missing field fails as a tool
 * result rather than a schema error.
 *
 * A new locale is not checked like a first write: the Document Service first copies the shared
 * (non-localized) fields from an existing locale (`copyNonLocalizedFields`), so only the
 * localized ones can be missing (`requiredOnNewLocale`). A first write has nothing to copy from
 * (`requiredOnCreate`).
 *
 * `tools/list` is the only thing an agent sees, so the late check is stated here, with the
 * fields it applies to (`getRequiredOnCreateFields`).
 */
const createViaUpdateNote = (params: {
  operation: string;
  draftAndPublish: boolean;
  localized: boolean;
  requiredOnCreate?: RequiredOnCreate;
  requiredOnNewLocale?: RequiredOnCreate;
}): string => {
  const { operation, draftAndPublish, localized, requiredOnCreate, requiredOnNewLocale } = params;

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

    return hasRequired(requiredOnCreate)
      ? requiredOnCreateSentence(
          draftAndPublish,
          'a write that creates (a new locale, or the first write of a single type)',
          requiredOnCreate
        )
      : '';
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

  // Loose on purpose: what a new locale still needs depends on the existing locale it is filled
  // from, so this names the localized fields and the conditional nested paths, nothing more.
  const newLocale = hasRequired(requiredOnNewLocale)
    ? ' A write that creates a new locale fills shared fields from an existing locale, and' +
      ` otherwise needs: ${listRequired(requiredOnNewLocale)}.`
    : ' A write that creates a new locale fills shared fields from an existing locale instead.';

  return `${firstWrite}${newLocale}`;
};

/**
 * Note appended to `update`/`write` on a localized model.
 *
 * When `update_*` or `write_*` creates a locale that does not exist yet, the Document Service
 * fills the document's non-localized (shared) attributes from an existing locale
 * (`document-service/repository.ts` → `copyNonLocalizedFields` →
 * `fillNonLocalizedAttributes`) before validating. The fill takes the existing value for a
 * shared field that is omitted or `null` (it tests `isNil`, so a clear sent there does not land),
 * for an empty list on a shared repeatable component or dynamic zone, and, recursively, for the
 * keys left out of a shared single component that is sent. A non-empty shared value that is
 * sent is kept, and the i18n sync then writes the result to every other locale. Since the
 * result depends on the other locale, the note stays loose: it says what is filled, and that a
 * field still missing fails the call by name.
 *
 * This is Document Service behaviour, not an MCP one — REST and the admin Content Manager
 * enter at the same seam and lose the clear identically, and the same `null` on an
 * *existing* locale is a real write on every surface. It is stated here only because the
 * advertised schema accepts `null`, so an agent would otherwise expect the clear to land.
 *
 * The note also says that component ids only apply to an existing locale: the handlers reject
 * them on a create (`assertNoComponentIdsOnCreate`).
 */
const LOCALIZED_NEW_LOCALE_NOTE =
  ' When this creates a locale that does not exist yet, shared (non-localized) fields are' +
  ' filled from an existing locale of the same document: fields left out, null values, keys' +
  ' left out of a shared component, and empty lists on shared repeatable components or dynamic' +
  " zones all take the existing locale's value, and a shared value you do send is written to" +
  ' every locale. So a shared field cannot be cleared in the same call that creates the locale;' +
  ' clearing one on a locale that already exists works normally. If a required field is still' +
  ' missing, the call fails and names it. Component "id"s only apply to a locale that already' +
  ' exists: send components without "id" when creating one.';

/**
 * Generates the `title` and `description` metadata for a derived MCP tool.
 * Appends operation-specific notes for write/publish/unpublish/discard_draft operations,
 * on update/write the late required check of a create (see `createViaUpdateNote`) when
 * something is required on it, and on a localized model the new-locale note for
 * update/write (see `LOCALIZED_NEW_LOCALE_NOTE`).
 */
export const describeTool = (params: {
  apiID: string;
  uid: string;
  operation: string;
  draftAndPublish?: boolean;
  localized?: boolean;
  /** Required when update/write creates with nothing to copy from (`getRequiredOnCreateFields`). */
  requiredOnCreate?: RequiredOnCreate;
  /** Required when update/write creates a new locale of a localized model: localized fields only. */
  requiredOnNewLocale?: RequiredOnCreate;
}): { title: string; description: string } => {
  const {
    apiID,
    uid,
    operation,
    draftAndPublish,
    localized,
    requiredOnCreate,
    requiredOnNewLocale,
  } = params;
  const operationNoteByType: Partial<Record<string, string>> = {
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

  const createNote = canCreate
    ? createViaUpdateNote({
        operation,
        draftAndPublish: draftAndPublish === true,
        localized: localized === true,
        requiredOnCreate,
        requiredOnNewLocale,
      })
    : '';

  const newLocaleNote = canCreate && localized === true ? LOCALIZED_NEW_LOCALE_NOTE : '';

  return {
    title: `Content: ${apiID} — ${operation}`,
    description: `Content-manager ${operation} for ${uid}.${operationNoteByType[operation] ?? ''}${createNote}${newLocaleNote}`,
  };
};
