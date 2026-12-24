import { contentTypes as contentTypesUtils, deniesAll, errors } from '@strapi/utils';
import type { PermissionChecker } from '@strapi/utils';
import type { Core, Modules, UID } from '@strapi/types';

type PermissionUtilities = Modules.ContentAPI.PermissionUtilities;

type Status = 'draft' | 'published';

/** A `locale` as a request gives it: one locale, `'*'`, a list of them, or none */
type Locale = string | string[] | undefined;

type Params = Record<string, unknown>;

type WriteStep = Modules.ContentAPI.WriteStep;
type Writer = Modules.ContentAPI.Writer;

/** What the operation takes: the public options, the internal ones, and a locale as a request gives it */
type Options = Omit<Modules.ContentAPI.WriteOptions, 'locale' | 'status'> &
  Modules.ContentAPI.WriteInternalOptions & {
    locale?: Locale;
    // A request's status as it came: it is checked only when nothing validated it before
    status?: unknown;
  };

const ACTIONS = new Set<unknown>(['create', 'update', 'delete']);

interface WriteParams {
  strapi: Core.Strapi;
  checker: Pick<PermissionChecker, 'filtersFor'>;
  isSubjectAware: PermissionUtilities['isSubjectAware'];
  resolveWriteStatus: PermissionUtilities['resolveWriteStatus'];
  assertEntry: PermissionUtilities['assertEntry'];
  assertWritten: PermissionUtilities['assertWritten'];
  publishIfAllowed: PermissionUtilities['publishIfAllowed'];
}

/** A `locale` that names one locale, or nothing: a list, `'*'` and `''` name none */
const oneLocale = (locale: unknown) =>
  typeof locale === 'string' && locale !== '' && locale !== '*' ? locale : undefined;

/**
 * The versions a write leaves that are judged: the draft of a draft & publish type, and the
 * published version too when the write publishes. The only version of a type without it has no status.
 */
const writtenStatuses = (
  hasDraftAndPublish: boolean,
  status: Status | undefined
): Array<Status | undefined> => {
  if (!hasDraftAndPublish) {
    return [undefined];
  }

  return status === 'published' ? ['draft', 'published'] : ['draft'];
};

/** The keys a caller's `params` can never set: the operation decides them */
const RESERVED_PARAMS = ['documentId', 'data', 'locale', 'status'];

const withoutReserved = (params: Params | undefined): Params =>
  Object.fromEntries(
    Object.entries(params ?? {}).filter(([key]) => !RESERVED_PARAMS.includes(key))
  );

/**
 * The writer that goes straight to the Document Service, for custom code. A single type has one
 * document, which it finds itself: `update` creates it when there is none, and `delete` of none is
 * a 404.
 */
const createDocumentWriter = (
  strapi: Core.Strapi,
  uid: UID.ContentType,
  isSingle: boolean
): Writer => {
  const documents = () => strapi.documents(uid) as any;

  const firstDocumentId = async (): Promise<string | undefined> => {
    const existing = await strapi.db.query(uid).findOne({ select: ['documentId'] });

    return existing?.documentId || undefined;
  };

  return {
    create: (params) => documents().create(params),

    async update(documentId, params) {
      const id = isSingle && documentId === undefined ? await firstDocumentId() : documentId;

      return id === undefined
        ? documents().create(params)
        : documents().update({ ...params, documentId: id });
    },

    async delete(documentId, params) {
      const id = isSingle && documentId === undefined ? await firstDocumentId() : documentId;

      if (id === undefined) {
        throw new errors.NotFoundError('Not Found');
      }

      return documents().delete({ ...params, documentId: id });
    },

    read: (documentId, params) => documents().findOne({ ...params, documentId }),
  };
};

/**
 * The write operation of the Content API: `strapi.contentAPI.permissions.write`. See its type for
 * what it does and the order it does it in. What the core controllers and GraphQL resolvers did
 * each in their own way lives here once, so a custom controller gets the same checks by calling it.
 *
 * Every step that asks the caller's permissions is behind `isSubjectAware`: API tokens and Users &
 * Permissions get the write with no extra query and no transaction. For the others, nothing is
 * written before it has been judged, and what can only be judged once it is written (the data, a
 * conditioned `publish`) is judged in the transaction that writes it, so a refusal leaves nothing.
 */
export const createWrite = ({
  strapi,
  checker,
  isSubjectAware,
  resolveWriteStatus,
  assertEntry,
  assertWritten,
  publishIfAllowed,
}: WriteParams): PermissionUtilities['write'] => {
  const write = async (auth: unknown, uid: UID.ContentType, rawOptions: Options) => {
    const options = (rawOptions ?? {}) as Options;
    const { action } = options;

    // For every caller: what isn't one of the three is not a write to judge
    if (!ACTIONS.has(action)) {
      throw new Error(`permissions.write: unknown action "${String(action)}"`);
    }

    const contentType = strapi.contentType(uid);

    // The registry is a plain object: only a schema that names itself by the uid counts
    if (contentType?.uid !== uid) {
      throw new Error(`permissions.write: unknown content type "${String(uid)}"`);
    }

    const isSingle = contentTypesUtils.isSingleType(contentType);
    const hasDraftAndPublish = contentTypesUtils.hasDraftAndPublish(contentType);

    if (isSingle && action === 'create') {
      throw new Error(
        `permissions.write: "${uid}" is a single type, written with the action "update"`
      );
    }

    // A single type finds its own document, whatever is given
    const givenId = isSingle ? undefined : options.documentId;

    const aware = isSubjectAware(auth);

    // A caller that isn't subject-aware and brings its own writer (the REST core actions) leaves a
    // missing id to that writer, as it always did
    if (
      !isSingle &&
      action !== 'create' &&
      (typeof givenId !== 'string' || givenId === '') &&
      (aware || options.writer === undefined)
    ) {
      throw new errors.ValidationError(`permissions.write: "${action}" needs a documentId`);
    }

    const writer = options.writer ?? createDocumentWriter(strapi, uid, isSingle);
    const locale = options.locale;
    const requested = options.status as Status | undefined;

    // Nothing has judged a status the request didn't validate: refuse what is not one
    if (
      options.prepareQuery === undefined &&
      requested !== undefined &&
      requested !== 'draft' &&
      requested !== 'published'
    ) {
      throw new errors.ValidationError('permissions.write: status is "draft" or "published"');
    }

    /**
     * The Document Service params of the write besides its data. With a hook they are what the hook
     * gives. Without one they are the caller's `params` and the `locale`, set after them so no
     * `params` key can replace it; the status is set once resolved.
     */
    const baseParams = async (step: WriteStep): Promise<Params> => {
      if (options.prepareQuery) {
        return options.prepareQuery(step);
      }

      return {
        ...withoutReserved(options.params),
        ...(locale === undefined ? {} : { locale }),
      };
    };

    /** The locale the stored entry is checked in: the sanitized query's, or the one given */
    const entryLocaleOf = (params: Params): string | string[] | undefined =>
      (options.prepareQuery ? params.locale : locale) as string | string[] | undefined;

    const assertCanCreate = () => {
      if (deniesAll(checker.filtersFor(auth, 'create', uid))) {
        throw new errors.ForbiddenError();
      }
    };

    /**
     * Whether an update of the document would create the entry of its locale, as the Document
     * Service does when the document has none there. A list or `'*'` adds no locale, and a type
     * that is not localized has none to add.
     */
    const addsLocale = async (documentId: string) => {
      if (
        !strapi.localization.isLocalizedContentType(contentType) ||
        locale === '*' ||
        Array.isArray(locale) ||
        (locale !== undefined && typeof locale !== 'string')
      ) {
        return false;
      }

      const stored = await strapi.documents(uid).count({
        filters: { documentId } as never,
        ...(hasDraftAndPublish ? { status: 'draft' as const } : {}),
        ...(locale === undefined ? {} : { locale }),
      });

      return stored === 0;
    };

    /** The document of a single type, as the service finds it (any row of the type) */
    const existingDocumentId = async (): Promise<string | undefined> => {
      const existing = await strapi.db.query(uid).findOne({ select: ['documentId'] });

      return existing?.documentId || undefined;
    };

    if (action === 'delete') {
      const params = await baseParams({
        action,
        status: undefined,
        creates: false,
        documentId: givenId,
      });

      let documentId = givenId;

      if (aware && isSingle) {
        documentId = await existingDocumentId();

        // A delete with no document yet answers 404, as a refused one does, so the caller can't
        // tell a document they may not delete from one that isn't there
        if (documentId === undefined) {
          throw new errors.NotFoundError('Not Found');
        }
      }

      // The Document Service's `delete` ignores filters: every version it removes must be the
      // caller's, in the locale it removes. The check itself asks nothing of a caller that is not
      // subject-aware
      if (aware || !isSingle) {
        await assertEntry(auth, 'delete', uid, documentId as string, {
          locale: entryLocaleOf(params),
        });
      }

      return writer.delete(documentId, params);
    }

    // create and update
    let documentId = givenId;
    let creates = false;
    let adds = false;

    if (aware) {
      if (isSingle) {
        documentId = await existingDocumentId();

        // With none yet, the first update creates the document: it is a create, for the owner and
        // the rows that say who may
        creates = documentId === undefined;
      }

      if (action === 'create' || creates) {
        assertCanCreate();
      }

      if (action === 'update' && documentId !== undefined) {
        adds = await addsLocale(documentId);

        if (adds) {
          assertCanCreate();
        }
      }
    }

    // A caller without `publish` writes a draft, whatever the request asks for
    const resolved = await resolveWriteStatus(auth, uid, {
      requested,
      ...(action === 'update' && documentId !== undefined && !adds ? { documentId } : {}),
      ...(locale === undefined ? {} : { locale }),
    });

    // `published` asked for and not granted is a refusal, not a draft the caller didn't ask for. A
    // conditioned `publish` can only be decided on the draft as written, below
    if (
      aware &&
      requested === 'published' &&
      resolved.status !== 'published' &&
      !resolved.publishAfterCreate
    ) {
      throw new errors.ForbiddenError();
    }

    const step: WriteStep = {
      action,
      status: resolved.status,
      creates: creates || adds,
      documentId,
    };

    const params = await baseParams(step);
    const entryLocale = entryLocaleOf(params);

    /** The status the service is handed: the resolved one, for a caller who is subject-aware */
    let statusParam: { status?: string } = {};

    if (aware && resolved.status !== undefined) {
      statusParam = { status: resolved.status };
    } else if (!options.prepareQuery && requested !== undefined) {
      statusParam = { status: requested };
    }

    // The Document Service's `update` ignores filters: the stored entry must be the caller's
    // (the check itself asks nothing of a caller that is not subject-aware)
    if ((aware || !isSingle) && action === 'update' && documentId !== undefined) {
      await assertEntry(auth, 'update', uid, documentId, { locale: entryLocale });

      // An update that publishes replaces the published version: it must be the caller's too. A new
      // locale has none to replace
      if (aware && !adds && hasDraftAndPublish && resolved.status === 'published') {
        await assertEntry(auth, 'publish', uid, documentId, { locale: entryLocale });
      }
    }

    let data: Params;

    if (options.prepareInput) {
      data = await options.prepareInput(step);
    } else {
      const input = options.data;

      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new errors.ValidationError('Missing "data" payload');
      }

      const inputOptions = {
        auth,
        action,
        ...(action === 'update' && documentId !== undefined ? { documentId } : {}),
        ...(typeof locale === 'string' ? { locale } : {}),
        ...(step.creates ? { creates: true } : {}),
      };

      await strapi.contentAPI.validate.input(input, contentType, inputOptions);
      data = (await strapi.contentAPI.sanitize.input(input, contentType, inputOptions)) as Params;
    }

    // The status and the data are set last: nothing in `params` can replace them
    const finalParams: Params = { ...params, ...statusParam, data };

    if (!aware) {
      // API tokens and Users & Permissions: the write, as they always had it
      return action === 'create'
        ? writer.create(finalParams)
        : writer.update(documentId, finalParams);
    }

    /**
     * Judges the data a create or update wrote against the caller's conditions for the action, in
     * the transaction that wrote it. The written version is the entity's locale (the request's one
     * locale when `fields` left it out) and the draft; a write that publishes is judged on the
     * published version as well.
     */
    const judgeWritten = async (judged: 'create' | 'update', written: any) => {
      const writtenLocale =
        typeof written?.locale === 'string' ? written.locale : oneLocale(entryLocale ?? locale);

      for (const status of writtenStatuses(hasDraftAndPublish, resolved.status)) {
        await assertWritten(auth, judged, uid, written?.documentId, {
          locale: writtenLocale,
          status,
        });
      }
    };

    /**
     * Publishes a draft the caller just wrote when their conditioned `publish` row matches it as
     * written, and answers with the published version when it did (read as the request asked:
     * `fields` and `populate`), the draft otherwise. A caller who asked for `published` and doesn't
     * get it is refused, and the transaction takes the write back.
     */
    const publishWritten = async (written: any) => {
      if (!resolved.publishAfterCreate) {
        return written;
      }

      const writtenId = written?.documentId;
      const writtenLocale =
        typeof written?.locale === 'string' ? written.locale : oneLocale(entryLocale ?? locale);

      if (typeof writtenId !== 'string') {
        if (requested === 'published') {
          throw new errors.ForbiddenError();
        }

        return written;
      }

      if (!(await publishIfAllowed(auth, uid, writtenId, { locale: writtenLocale }))) {
        if (requested === 'published') {
          throw new errors.ForbiddenError();
        }

        return written;
      }

      const read = await writer.read(writtenId, {
        ...(params.fields === undefined ? {} : { fields: params.fields }),
        ...(params.populate === undefined ? {} : { populate: params.populate }),
        ...(writtenLocale === undefined ? {} : { locale: writtenLocale }),
        status: 'published',
      });

      return read ?? written;
    };

    if (action === 'create') {
      // The data written must match the caller's `create` conditions, and a conditioned `publish`
      // can only be checked against the entry once it exists: both are judged in the transaction
      // that writes it, so a refusal leaves nothing behind (and no event, which waits for commit)
      return strapi.db.transaction(async () => {
        const written = await writer.create(finalParams);

        await judgeWritten('create', written);

        return publishWritten(written);
      });
    }

    if (isSingle && creates) {
      // The first document, written where it is checked: the service finds the document again when
      // it writes, so one another request created since the first look would be updated with this
      // write's owner stamp. Looked up again in the transaction, such a document is held to the
      // update checks before the write, and the written document must be the one checked or, with
      // none, the only one. With none, the written document is held to the update checks once
      // written: one the service found between that look and its own is refused, and one this
      // write created carries the caller as owner through the create stamp. A document a condition
      // does not match is refused, fail closed. A mismatch rolls the write back
      return strapi.db.transaction(async () => {
        const current = await existingDocumentId();

        if (current !== undefined) {
          await assertEntry(auth, 'update', uid, current, { locale: entryLocale });

          if (hasDraftAndPublish && resolved.status === 'published') {
            await assertEntry(auth, 'publish', uid, current, { locale: entryLocale });
          }
        }

        const written: any = await writer.update(current, finalParams);
        const writtenId: string | undefined =
          typeof written?.documentId === 'string' && written.documentId !== ''
            ? written.documentId
            : current;

        const others =
          writtenId === undefined
            ? 0
            : await strapi.db.query(uid).count({ where: { documentId: { $ne: writtenId } } });

        if (
          writtenId === undefined ||
          (current !== undefined && writtenId !== current) ||
          others > 0
        ) {
          throw new errors.NotFoundError('Not Found');
        }

        if (current === undefined) {
          await assertEntry(auth, 'update', uid, writtenId, { locale: entryLocale });
        }

        // A document this write created is judged against the `create` conditions
        await judgeWritten(current === undefined ? 'create' : 'update', {
          ...written,
          documentId: writtenId,
        });

        return publishWritten(written);
      });
    }

    // The entry the update adds must be the caller's to write once it exists, as the others are
    // before; the data written must match the caller's conditions for the action (`create` for an
    // added locale); and a conditioned `publish` is decided on the draft as written. All are judged
    // in the transaction that writes it, so a mismatch leaves nothing behind
    return strapi.db.transaction(async () => {
      const written = await writer.update(documentId, finalParams);

      if (adds && documentId !== undefined) {
        await assertEntry(auth, 'update', uid, documentId, { locale: entryLocale });
      }

      await judgeWritten(adds ? 'create' : 'update', written);

      return publishWritten(written);
    });
  };

  return write as PermissionUtilities['write'];
};
