import { contentTypes, validate } from '@strapi/utils';
import type { Core, Modules, Struct, UID } from '@strapi/types';

import { selectionPopulate } from './selection-populate';

type Status = 'draft' | 'published';

/**
 * A string argument as the Content API helpers read it. GraphQL gives `null` for an argument the
 * client sent as `null`, which `entryMatches` takes for a locale it can't place (a 404), so a
 * `null` or an empty string is no value at all.
 */
export const stringArg = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** The publication status a mutation asked for, when it is one (GraphQL sends `null` for none) */
export const statusArg = (value: unknown): Status | undefined =>
  value === 'draft' || value === 'published' ? value : undefined;

/**
 * Whether the caller's ability carries subject-aware permissions (end users). Every step of the
 * Content API permission engine that GraphQL adds sits behind it, so tokens and Users &
 * Permissions get what they got before.
 */
export const isSubjectAware = (strapi: Core.Strapi, context: unknown): boolean =>
  strapi.contentAPI.permissions.isSubjectAware(
    (context as { state?: { auth?: unknown } } | undefined)?.state?.auth
  );

/**
 * The status and locale an output was read in, which the field rules need to ask about an entry in
 * the version and locale it is. A localized type that names no locale is read in the
 * default locale; a `locale` of `'*'` stands for several and places no entry.
 */
export const getOutputScope = async (
  strapi: Core.Strapi,
  contentType: Struct.Schema,
  request: { status?: unknown; locale?: unknown }
) => {
  const scope: { status?: Status; locale?: string } = {};

  if (request.status === 'draft' || request.status === 'published') {
    scope.status = request.status;
  }

  const locale = stringArg(request.locale);

  if (locale !== undefined) {
    scope.locale = locale;
  } else if (strapi.localization?.isLocalizedContentType(contentType)) {
    const defaultLocale = await strapi.localization.getDefaultLocale();

    if (typeof defaultLocale === 'string') {
      scope.locale = defaultLocale;
    }
  }

  return scope;
};

/** What the nested resolvers of a mutation's response read their relations in */
export interface WriteScope {
  status: Status;
}

/**
 * Remembers the version a mutation returned, by the response key of its root field, so the
 * association resolver reads the relations of the response the way a query's do (the drafts gate
 * included). A type without draft & publish is read as published.
 */
export const recordWriteScope = (
  context: { writeScopeByPath?: Map<string | number, WriteScope> },
  info: { path?: { key?: string | number } } | undefined,
  contentType: Struct.ContentTypeSchema,
  entity: unknown
) => {
  const key = info?.path?.key;

  if (key === undefined) {
    return;
  }

  const isDraft =
    contentTypes.hasDraftAndPublish(contentType) &&
    !(entity as { publishedAt?: unknown } | null | undefined)?.publishedAt;

  context.writeScopeByPath ??= new Map();
  context.writeScopeByPath.set(key, { status: isDraft ? 'draft' : 'published' });
};

/** The parts of a GraphQL AST argument the walk reads */
interface ArgumentNode {
  name: { value: string };
  value: { kind: string; name?: { value: string } };
}

interface MutationInfo {
  fieldNodes?: readonly { arguments?: readonly ArgumentNode[] }[];
  variableValues?: Record<string, unknown>;
  path?: { key?: string | number };
  fragments?: Record<string, unknown>;
}

/**
 * The publication status the client asked for, as `permissions.write` takes it: `undefined` when
 * the client named none. The `status` argument has a schema default (`published`), so its value
 * can't say whether the client sent it: the field nodes of the mutation do. It is sent when any
 * occurrence of the field carries the argument as a literal or as a variable that has a value
 * (a variable the request left out, with no default of its own, leaves the schema default).
 * `draft` is never the default, so it is always the client's. An omitted status falls back to a
 * draft for a caller who may not publish, and `published` asked for without the permission is refused.
 */
export const requestedStatus = (value: unknown, info: MutationInfo | undefined) => {
  const status = statusArg(value);

  if (status !== 'published') {
    return status;
  }

  const sent = (info?.fieldNodes ?? []).some((node) =>
    (node.arguments ?? []).some((argument) => {
      if (argument.name.value !== 'status') {
        return false;
      }

      if (argument.value.kind === 'Variable') {
        const name = argument.value.name?.value;

        return name !== undefined && info?.variableValues?.[name] !== undefined;
      }

      return true;
    })
  );

  return sent ? status : undefined;
};

/** What a write needs of the core operation: its options, and the hooks of its internal ones */
type InternalWrite = (
  auth: unknown,
  uid: UID.ContentType,
  options: Modules.ContentAPI.WriteOptions & Modules.ContentAPI.WriteInternalOptions
) => Promise<unknown>;

/**
 * The write helpers of the GraphQL mutations for one content type. The checks of a write are
 * `strapi.contentAPI.permissions.write`'s, the same ones the core controllers make for REST; a
 * mutation gives it what only GraphQL knows: the check of the drafts its response selects, which
 * runs where the response's relations are judged, before the data is validated. The caller checks
 * `isSubjectAware` first.
 */
export const createWriteGuard = (strapi: Core.Strapi, contentType: Struct.ContentTypeSchema) => {
  const uid = contentType.uid as UID.ContentType;

  /**
   * Refuses (403 `DRAFT_READ_FORBIDDEN`) a write whose response selects relations of a draft &
   * publish type the caller may not read drafts of, before anything is written: the
   * response's relations are read in the status the write resolved to, as REST's populate is, and
   * REST's drafts gate refuses that populate before its write too. The written type itself is not
   * gated (a write returns what it wrote).
   */
  const assertSelectionDrafts = async (
    auth: unknown,
    status: Status | undefined,
    info: Parameters<typeof selectionPopulate>[2]
  ) => {
    const populate = selectionPopulate(strapi, contentType, info);

    if (Object.keys(populate).length === 0) {
      return;
    }

    await validate.assertDraftAccess(
      { populate, ...(status === undefined ? {} : { status }) },
      contentType as never,
      {
        auth,
        checker: strapi.contentAPI.permissions.checker,
        getModel: (modelUid: string) => strapi.getModel(modelUid as never) as never,
        skipRoot: true,
      }
    );
  };

  /**
   * Writes through `permissions.write`. `prepareInput` is called once the write's status and stored
   * entry are judged: the mutation judges its selection there, then validates and sanitizes the data.
   */
  const write = (
    auth: unknown,
    options: Modules.ContentAPI.WriteOptions & Modules.ContentAPI.WriteInternalOptions
  ) => (strapi.contentAPI.permissions.write as unknown as InternalWrite)(auth, uid, options);

  return { assertSelectionDrafts, write };
};
