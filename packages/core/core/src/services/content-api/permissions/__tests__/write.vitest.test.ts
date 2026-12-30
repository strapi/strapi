import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DENY_ALL_FILTER, errors } from '@strapi/utils';
import type { Core, Struct } from '@strapi/types';

import { createWrite } from '../write';

const ARTICLE = 'api::article.article';
const NOTE = 'api::note.note';
const HOME = 'api::home.home';

const schemaOf = (uid: string, kind: string, name: string, draftAndPublish: boolean) =>
  ({
    uid,
    modelType: 'contentType',
    kind,
    info: { singularName: name, pluralName: `${name}s`, displayName: name },
    options: { draftAndPublish },
    attributes: { title: { type: 'string' } },
  }) as unknown as Struct.ContentTypeSchema;

const TYPES: Record<string, Struct.ContentTypeSchema> = {
  [ARTICLE]: schemaOf(ARTICLE, 'collectionType', 'article', true),
  [NOTE]: schemaOf(NOTE, 'collectionType', 'note', false),
  [HOME]: schemaOf(HOME, 'singleType', 'home', true),
};

const auth = { strategy: { name: 'end-users' }, credentials: { id: 1 } };

type Resolved = { status: 'draft' | 'published' | undefined; publishAfterCreate: boolean };

describe('Content API permissions: write', () => {
  let aware: boolean;
  let localized: boolean;
  let stored: number;
  let others: number;
  let firstDocument: { documentId: string } | null;
  let log: string[];
  let resolved: Resolved | null;

  let documentsApi: Record<string, ReturnType<typeof vi.fn>>;
  let dbQuery: ReturnType<typeof vi.fn>;
  let transaction: ReturnType<typeof vi.fn>;
  let validateInput: ReturnType<typeof vi.fn>;
  let sanitizeInput: ReturnType<typeof vi.fn>;
  let deps: {
    checker: { filtersFor: ReturnType<typeof vi.fn> };
    isSubjectAware: ReturnType<typeof vi.fn>;
    resolveWriteStatus: ReturnType<typeof vi.fn>;
    assertEntry: ReturnType<typeof vi.fn>;
    assertWritten: ReturnType<typeof vi.fn>;
    publishIfAllowed: ReturnType<typeof vi.fn>;
  };
  let write: (auth: unknown, uid: any, options: any) => Promise<any>;

  beforeEach(() => {
    aware = true;
    localized = false;
    stored = 1;
    others = 0;
    firstDocument = { documentId: 'h1' };
    log = [];
    resolved = null;

    documentsApi = {
      create: vi.fn(async (params: any) => {
        log.push('write:create');
        return { documentId: 'new1', locale: params.locale ?? 'en', ...params.data };
      }),
      update: vi.fn(async (params: any) => {
        log.push('write:update');
        return { documentId: params.documentId, locale: params.locale ?? 'en' };
      }),
      delete: vi.fn(async (params: any) => {
        log.push('write:delete');
        return { documentId: params.documentId };
      }),
      findOne: vi.fn(async (params: any) => ({ documentId: params.documentId, published: true })),
      count: vi.fn(async () => stored),
    };
    dbQuery = vi.fn(() => ({
      findOne: vi.fn(async () => firstDocument),
      count: vi.fn(async () => others),
    }));
    transaction = vi.fn(async (callback: () => Promise<unknown>) => {
      log.push('tx:begin');

      try {
        const result = await callback();
        log.push('tx:commit');

        return result;
      } catch (error) {
        log.push('tx:rollback');
        throw error;
      }
    });
    validateInput = vi.fn(async () => {
      log.push('validate.input');
    });
    sanitizeInput = vi.fn(async (data: any) => {
      log.push('sanitize.input');

      return { ...data, sanitized: true };
    });

    const strapi = {
      contentType: vi.fn((uid: string) => TYPES[uid]),
      documents: vi.fn(() => documentsApi),
      db: { query: dbQuery, transaction },
      localization: { isLocalizedContentType: vi.fn(() => localized) },
      contentAPI: {
        validate: { input: validateInput },
        sanitize: { input: sanitizeInput },
      },
    } as unknown as Core.Strapi;

    deps = {
      checker: { filtersFor: vi.fn(() => ({})) },
      isSubjectAware: vi.fn(() => aware),
      resolveWriteStatus: vi.fn(async (_auth: unknown, _uid: string, opts: any) => {
        log.push('resolveStatus');

        return aware && resolved ? resolved : { status: opts.requested, publishAfterCreate: false };
      }),
      assertEntry: vi.fn(async (_auth: unknown, action: string) => {
        log.push(`assertEntry:${action}`);
      }),
      assertWritten: vi.fn(
        async (_auth: unknown, action: string, _uid: string, _id: string, scope: any) => {
          log.push(`assertWritten:${action}:${scope.status ?? 'none'}`);
        }
      ),
      publishIfAllowed: vi.fn(async () => false),
    };

    write = createWrite({ strapi, ...deps } as never) as never;
  });

  describe('every caller', () => {
    it.each([undefined, 'publish', 'find', 'UPDATE', 7])(
      'throws for the action %s, and writes nothing',
      async (action) => {
        for (const isAware of [true, false]) {
          aware = isAware;

          await expect(
            write(auth, ARTICLE, { action, documentId: 'a1', data: {} })
          ).rejects.toThrow(/unknown action/);
        }

        expect(documentsApi.create).not.toHaveBeenCalled();
        expect(documentsApi.update).not.toHaveBeenCalled();
        expect(documentsApi.delete).not.toHaveBeenCalled();
      }
    );

    it('throws for a uid that is not a content type, and for a create of a single type', async () => {
      await expect(write(auth, 'api::nope.nope', { action: 'create', data: {} })).rejects.toThrow(
        /unknown content type/
      );
      await expect(write(auth, HOME, { action: 'create', data: {} })).rejects.toThrow(
        /single type/
      );
      expect(documentsApi.create).not.toHaveBeenCalled();
    });

    it.each([undefined, '', 7, {}, ['a1']])(
      'fails closed when the documentId of an update or a delete of a collection type is %j',
      async (documentId) => {
        for (const isAware of [true, false]) {
          aware = isAware;

          for (const action of ['update', 'delete']) {
            await expect(
              write(auth, ARTICLE, { action, documentId, data: { title: 't' } })
            ).rejects.toBeInstanceOf(errors.ValidationError);
          }
        }

        expect(documentsApi.update).not.toHaveBeenCalled();
        expect(documentsApi.delete).not.toHaveBeenCalled();
        expect(deps.assertEntry).not.toHaveBeenCalled();
      }
    );

    describe('with a writer of its own and no documentId', () => {
      const writerOf = () => ({
        create: vi.fn(async () => ({ documentId: 'w1', locale: 'en' })),
        update: vi.fn(async () => ({ documentId: 'a1', locale: 'en' })),
        delete: vi.fn(async () => ({ documentId: 'a1' })),
        read: vi.fn(async () => ({ documentId: 'a1', published: true })),
      });

      it.each(['update', 'delete'])(
        'leaves the %s to the writer for a caller that is not subject-aware',
        async (action) => {
          aware = false;
          const writer = writerOf();

          await write(auth, ARTICLE, { action, writer, data: {} });

          expect((writer as any)[action]).toHaveBeenCalledTimes(1);
          expect((writer as any)[action].mock.calls[0][0]).toBeUndefined();
        }
      );

      it.each(['update', 'delete'])('refuses the %s of a subject-aware caller', async (action) => {
        aware = true;
        const writer = writerOf();

        await expect(write(auth, ARTICLE, { action, writer, data: {} })).rejects.toBeInstanceOf(
          errors.ValidationError
        );
        expect(writer.update).not.toHaveBeenCalled();
        expect(writer.delete).not.toHaveBeenCalled();
      });
    });

    it('needs no documentId for a create, and ignores one for a single type', async () => {
      await write(auth, ARTICLE, { action: 'create', data: { title: 't' } });
      await write(auth, HOME, { action: 'update', documentId: 'other', data: { title: 't' } });

      expect(documentsApi.update).toHaveBeenCalledWith(
        expect.objectContaining({ documentId: 'h1' })
      );
    });

    it('lets no key of params replace the document, the data, the locale or the status', async () => {
      aware = false;

      await write(auth, ARTICLE, {
        action: 'update',
        documentId: 'a1',
        locale: 'fr',
        status: 'draft',
        data: { title: 't' },
        params: {
          documentId: 'evil',
          data: { title: 'evil' },
          locale: 'zz',
          status: 'published',
          fields: ['title'],
          populate: ['tags'],
        },
      });

      expect(documentsApi.update).toHaveBeenCalledWith({
        documentId: 'a1',
        locale: 'fr',
        status: 'draft',
        data: { title: 't', sanitized: true },
        fields: ['title'],
        populate: ['tags'],
      });
    });

    it('refuses a status that is neither draft nor published when no hook validated it', async () => {
      await expect(
        write(auth, ARTICLE, { action: 'create', status: 'DRAFT', data: {} })
      ).rejects.toBeInstanceOf(errors.ValidationError);
      expect(documentsApi.create).not.toHaveBeenCalled();
    });

    it('refuses data that is not an object', async () => {
      await expect(write(auth, ARTICLE, { action: 'create', data: 'nope' })).rejects.toBeInstanceOf(
        errors.ValidationError
      );
      await expect(write(auth, ARTICLE, { action: 'create' })).rejects.toBeInstanceOf(
        errors.ValidationError
      );
    });
  });

  describe('a create for a subject-aware caller', () => {
    it('judges before it writes, and judges the data in the transaction that wrote it', async () => {
      await write(auth, ARTICLE, { action: 'create', data: { title: 't' } });

      expect(log).toEqual([
        'resolveStatus',
        'validate.input',
        'sanitize.input',
        'tx:begin',
        'write:create',
        'assertWritten:create:draft',
        'tx:commit',
      ]);
      expect(documentsApi.create).toHaveBeenCalledWith({ data: { title: 't', sanitized: true } });
    });

    it('validates and sanitizes the data as a create for the caller, locale included', async () => {
      await write(auth, ARTICLE, { action: 'create', locale: 'fr', data: { title: 't' } });

      const options = { auth, action: 'create', locale: 'fr' };

      expect(validateInput).toHaveBeenCalledWith({ title: 't' }, TYPES[ARTICLE], options);
      expect(sanitizeInput).toHaveBeenCalledWith({ title: 't' }, TYPES[ARTICLE], options);
    });

    it('refuses with 403, before anything else, when the create rows give no entry', async () => {
      deps.checker.filtersFor.mockReturnValue(DENY_ALL_FILTER);

      await expect(
        write(auth, ARTICLE, { action: 'create', data: { title: 't' } })
      ).rejects.toBeInstanceOf(errors.ForbiddenError);

      expect(deps.checker.filtersFor).toHaveBeenCalledWith(auth, 'create', ARTICLE);
      expect(log).toEqual([]);
    });

    it('lets a create with a filter, an empty filter or no row through', async () => {
      for (const filters of [{ owner: { id: 1 } }, {}]) {
        deps.checker.filtersFor.mockReturnValue(filters);
        await write(auth, NOTE, { action: 'create', data: { title: 't' } });
      }

      expect(documentsApi.create).toHaveBeenCalledTimes(2);
    });

    it('rolls the create back when the data written is outside what the role allows', async () => {
      deps.assertWritten.mockRejectedValue(new errors.PolicyError('outside'));

      await expect(
        write(auth, ARTICLE, { action: 'create', data: { title: 't' } })
      ).rejects.toBeInstanceOf(errors.PolicyError);

      expect(log).toContain('write:create');
      expect(log.slice(-1)).toEqual(['tx:rollback']);
    });

    it('judges the published version too when the write publishes, and the only version of a type without draft & publish', async () => {
      resolved = { status: 'published', publishAfterCreate: false };

      await write(auth, ARTICLE, { action: 'create', status: 'published', data: {} });
      await write(auth, NOTE, { action: 'create', data: {} });

      expect(log.filter((entry) => entry.startsWith('assertWritten'))).toEqual([
        'assertWritten:create:draft',
        'assertWritten:create:published',
        'assertWritten:create:none',
      ]);
    });

    it("judges the written locale: the entity's, or the request's one", async () => {
      await write(auth, ARTICLE, { action: 'create', locale: 'fr', data: {} });
      documentsApi.create.mockResolvedValueOnce({ documentId: 'x' });
      await write(auth, ARTICLE, { action: 'create', locale: 'de', data: {} });
      documentsApi.create.mockResolvedValueOnce({ documentId: 'y' });
      await write(auth, ARTICLE, { action: 'create', locale: '*', data: {} });

      const locales = deps.assertWritten.mock.calls.map(([, , , , scope]) => scope.locale);

      expect(locales).toEqual(['fr', 'de', undefined]);
    });
  });

  describe('the status of a write', () => {
    it('writes a draft, and says why for explain mode, when nothing is asked and the caller cannot publish', async () => {
      resolved = { status: 'draft', publishAfterCreate: false };

      await write(auth, ARTICLE, { action: 'create', data: {} });

      expect(deps.resolveWriteStatus).toHaveBeenCalledWith(auth, ARTICLE, {
        requested: undefined,
      });
      expect(documentsApi.create).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'draft' })
      );
    });

    it('refuses with 403, before any hook runs or anything is written, a published status the caller has no publish row for', async () => {
      resolved = { status: 'draft', publishAfterCreate: false };
      const prepareQuery = vi.fn(async () => ({}));
      const prepareInput = vi.fn(async () => ({}));

      for (const action of ['create', 'update']) {
        await expect(
          write(auth, ARTICLE, {
            action,
            documentId: 'a1',
            status: 'published',
            prepareQuery,
            prepareInput,
          })
        ).rejects.toBeInstanceOf(errors.ForbiddenError);
      }

      expect(prepareQuery).not.toHaveBeenCalled();
      expect(prepareInput).not.toHaveBeenCalled();
      expect(deps.assertEntry).not.toHaveBeenCalled();
      expect(documentsApi.create).not.toHaveBeenCalled();
      expect(documentsApi.update).not.toHaveBeenCalled();
      expect(transaction).not.toHaveBeenCalled();
    });

    it('writes the draft a caller asked for, and the published version a caller who may publish asked for', async () => {
      resolved = { status: 'draft', publishAfterCreate: false };
      await write(auth, ARTICLE, { action: 'create', status: 'draft', data: {} });

      resolved = { status: 'published', publishAfterCreate: false };
      await write(auth, ARTICLE, { action: 'create', status: 'published', data: {} });

      expect(documentsApi.create.mock.calls.map(([params]) => params.status)).toEqual([
        'draft',
        'published',
      ]);
    });

    it('does not refuse a published status on a type without draft & publish', async () => {
      await write(auth, NOTE, { action: 'create', status: 'published', data: {} });

      expect(documentsApi.create).toHaveBeenCalled();
    });

    describe('with a conditioned publish row', () => {
      beforeEach(() => {
        resolved = { status: 'draft', publishAfterCreate: true };
      });

      it('publishes the draft as written when the row matches, and answers with the published version read as asked', async () => {
        deps.publishIfAllowed.mockResolvedValue(true);

        const result = await write(auth, ARTICLE, {
          action: 'create',
          status: 'published',
          params: { fields: ['title'], populate: ['tags'] },
          data: {},
        });

        expect(deps.publishIfAllowed).toHaveBeenCalledWith(auth, ARTICLE, 'new1', { locale: 'en' });
        expect(documentsApi.findOne).toHaveBeenCalledWith({
          documentId: 'new1',
          fields: ['title'],
          populate: ['tags'],
          locale: 'en',
          status: 'published',
        });
        expect(result).toEqual({ documentId: 'new1', published: true });
        expect(log.slice(-1)).toEqual(['tx:commit']);
      });

      it('refuses with 403 inside the transaction, so nothing is kept, when published was asked and the draft does not match', async () => {
        for (const action of ['create', 'update']) {
          log.length = 0;

          await expect(
            write(auth, ARTICLE, { action, documentId: 'a1', status: 'published', data: {} })
          ).rejects.toBeInstanceOf(errors.ForbiddenError);

          expect(log).toContain(`write:${action}`);
          expect(log.slice(-1)).toEqual(['tx:rollback']);
        }
      });

      it('keeps the draft, as before, when no status was asked for', async () => {
        const result = await write(auth, ARTICLE, { action: 'create', data: {} });

        expect(deps.publishIfAllowed).toHaveBeenCalled();
        expect(result).toMatchObject({ documentId: 'new1' });
        expect(documentsApi.findOne).not.toHaveBeenCalled();
        expect(log.slice(-1)).toEqual(['tx:commit']);
      });

      it('keeps the draft when the published version cannot be read back', async () => {
        deps.publishIfAllowed.mockResolvedValue(true);
        documentsApi.findOne.mockResolvedValue(null);

        await expect(write(auth, ARTICLE, { action: 'create', data: {} })).resolves.toMatchObject({
          documentId: 'new1',
        });
      });

      it('publishes nothing for an entity without a document id, and refuses it when published was asked', async () => {
        documentsApi.create.mockResolvedValue({ title: 'no id' });

        await expect(write(auth, ARTICLE, { action: 'create', data: {} })).resolves.toEqual({
          title: 'no id',
        });
        await expect(
          write(auth, ARTICLE, { action: 'create', status: 'published', data: {} })
        ).rejects.toBeInstanceOf(errors.ForbiddenError);
        expect(deps.publishIfAllowed).not.toHaveBeenCalled();
      });
    });
  });

  describe('an update of a collection type for a subject-aware caller', () => {
    it('checks the stored entry after the status and before the data is validated, and writes in a transaction', async () => {
      await write(auth, ARTICLE, { action: 'update', documentId: 'a1', data: { title: 't' } });

      expect(log).toEqual([
        'resolveStatus',
        'assertEntry:update',
        'validate.input',
        'sanitize.input',
        'tx:begin',
        'write:update',
        'assertWritten:update:draft',
        'tx:commit',
      ]);
      expect(deps.assertEntry).toHaveBeenCalledWith(auth, 'update', ARTICLE, 'a1', {
        locale: undefined,
      });
      expect(validateInput).toHaveBeenCalledWith({ title: 't' }, TYPES[ARTICLE], {
        auth,
        action: 'update',
        documentId: 'a1',
      });
    });

    it('writes nothing, and answers 404, when the stored entry is not the caller', async () => {
      deps.assertEntry.mockRejectedValue(new errors.NotFoundError('Not Found'));

      await expect(
        write(auth, ARTICLE, { action: 'update', documentId: 'a1', data: {} })
      ).rejects.toBeInstanceOf(errors.NotFoundError);

      expect(validateInput).not.toHaveBeenCalled();
      expect(transaction).not.toHaveBeenCalled();
      expect(documentsApi.update).not.toHaveBeenCalled();
    });

    it('checks the published version it replaces when it publishes, and a refusal keeps its 404', async () => {
      resolved = { status: 'published', publishAfterCreate: false };

      await write(auth, ARTICLE, {
        action: 'update',
        documentId: 'a1',
        status: 'published',
        locale: 'fr',
        data: {},
      });

      expect(deps.assertEntry.mock.calls.map(([, action]) => action)).toEqual([
        'update',
        'publish',
      ]);

      deps.assertEntry.mockImplementation(async (_auth: unknown, action: string) => {
        if (action === 'publish') {
          throw new errors.NotFoundError('Not Found');
        }
      });
      documentsApi.update.mockClear();

      await expect(
        write(auth, ARTICLE, {
          action: 'update',
          documentId: 'a1',
          status: 'published',
          data: {},
        })
      ).rejects.toBeInstanceOf(errors.NotFoundError);
      expect(documentsApi.update).not.toHaveBeenCalled();
    });

    it('is not a create when the document has an entry in the locale, and counts nothing for a type that is not localized', async () => {
      await write(auth, ARTICLE, { action: 'update', documentId: 'a1', locale: 'fr', data: {} });
      expect(documentsApi.count).not.toHaveBeenCalled();

      localized = true;
      await write(auth, ARTICLE, { action: 'update', documentId: 'a1', locale: 'fr', data: {} });

      expect(documentsApi.count).toHaveBeenCalledWith({
        filters: { documentId: 'a1' },
        status: 'draft',
        locale: 'fr',
      });
      expect(deps.assertWritten.mock.calls.map(([, action]) => action)).toEqual([
        'update',
        'update',
      ]);
      expect(validateInput.mock.calls[1][2]).not.toHaveProperty('creates');
    });

    it('writes an update that adds a locale as a create: create row, stamp, checked again once written', async () => {
      localized = true;
      stored = 0;

      await write(auth, ARTICLE, { action: 'update', documentId: 'a1', locale: 'fr', data: {} });

      expect(deps.checker.filtersFor).toHaveBeenCalledWith(auth, 'create', ARTICLE);
      expect(deps.resolveWriteStatus).toHaveBeenCalledWith(auth, ARTICLE, {
        requested: undefined,
        locale: 'fr',
      });
      expect(validateInput.mock.calls[0][2]).toMatchObject({ action: 'update', creates: true });
      expect(log.filter((entry) => entry !== 'resolveStatus')).toEqual([
        'assertEntry:update',
        'validate.input',
        'sanitize.input',
        'tx:begin',
        'write:update',
        'assertEntry:update',
        'assertWritten:create:draft',
        'tx:commit',
      ]);
    });

    it('refuses, with nothing written, an update that adds a locale when the create rows give no entry', async () => {
      localized = true;
      stored = 0;
      deps.checker.filtersFor.mockReturnValue(DENY_ALL_FILTER);

      await expect(
        write(auth, ARTICLE, { action: 'update', documentId: 'a1', locale: 'fr', data: {} })
      ).rejects.toBeInstanceOf(errors.ForbiddenError);

      expect(log).toEqual([]);
    });

    it('rolls the write back, and answers 404, when the version it adds does not match', async () => {
      localized = true;
      stored = 0;
      deps.assertEntry.mockImplementation(async () => {
        if (log.includes('write:update')) {
          throw new errors.NotFoundError('Not Found');
        }
      });

      await expect(
        write(auth, ARTICLE, { action: 'update', documentId: 'a1', locale: 'fr', data: {} })
      ).rejects.toBeInstanceOf(errors.NotFoundError);

      expect(log.slice(-1)).toEqual(['tx:rollback']);
    });

    it('adds no locale for a list, a wildcard or a malformed locale', async () => {
      localized = true;
      stored = 0;

      for (const locale of ['*', ['fr', 'de'], { x: 1 }]) {
        await write(auth, ARTICLE, { action: 'update', documentId: 'a1', locale, data: {} });
      }

      expect(documentsApi.count).not.toHaveBeenCalled();
    });

    it('decides a conditioned publish on the draft as written, in the transaction that writes it', async () => {
      resolved = { status: 'draft', publishAfterCreate: true };
      deps.publishIfAllowed.mockResolvedValue(true);

      const result = await write(auth, ARTICLE, { action: 'update', documentId: 'a1', data: {} });

      expect(deps.assertEntry.mock.calls.map(([, action]) => action)).toEqual(['update']);
      expect(deps.publishIfAllowed).toHaveBeenCalledWith(auth, ARTICLE, 'a1', { locale: 'en' });
      expect(result).toEqual({ documentId: 'a1', published: true });
      expect(log.indexOf('write:update')).toBeLessThan(log.indexOf('tx:commit'));
    });
  });

  describe('a single type', () => {
    it('is a create when there is no document yet: create row, stamp, nothing to match, written as the only one', async () => {
      firstDocument = null;

      await write(auth, HOME, { action: 'update', data: { title: 't' } });

      expect(deps.checker.filtersFor).toHaveBeenCalledWith(auth, 'create', HOME);
      expect(validateInput.mock.calls[0][2]).toMatchObject({ action: 'update', creates: true });
      expect(validateInput.mock.calls[0][2]).not.toHaveProperty('documentId');
      expect(documentsApi.create).toHaveBeenCalled();
      expect(log).toContain('assertWritten:create:draft');
      // The document the write created is held to the update checks once written
      expect(deps.assertEntry).toHaveBeenCalledWith(auth, 'update', HOME, 'new1', {
        locale: undefined,
      });
    });

    it('refuses the first update of a caller whose create rows give no entry', async () => {
      firstDocument = null;
      deps.checker.filtersFor.mockReturnValue(DENY_ALL_FILTER);

      await expect(write(auth, HOME, { action: 'update', data: {} })).rejects.toBeInstanceOf(
        errors.ForbiddenError
      );
      expect(log).toEqual([]);
    });

    it('does not refuse an update of an existing document for lack of a create row', async () => {
      deps.checker.filtersFor.mockReturnValue(DENY_ALL_FILTER);

      await write(auth, HOME, { action: 'update', data: {} });

      expect(documentsApi.update).toHaveBeenCalledWith(
        expect.objectContaining({ documentId: 'h1' })
      );
    });

    it('checks the stored document of an update, before the data is validated', async () => {
      await write(auth, HOME, { action: 'update', data: {} });

      expect(deps.assertEntry).toHaveBeenCalledWith(auth, 'update', HOME, 'h1', {
        locale: undefined,
      });
      expect(log.indexOf('assertEntry:update')).toBeLessThan(log.indexOf('validate.input'));
    });

    it('holds a document another request created since the first look to the update checks, before the write', async () => {
      firstDocument = null;
      dbQuery.mockImplementationOnce(() => ({ findOne: vi.fn(async () => null) }));
      dbQuery.mockImplementationOnce(() => ({
        findOne: vi.fn(async () => ({ documentId: 'h2' })),
      }));
      documentsApi.update.mockImplementation(async () => {
        log.push('write:update');

        return { documentId: 'h2' };
      });

      await write(auth, HOME, { action: 'update', data: {} });

      expect(deps.assertEntry).toHaveBeenCalledWith(auth, 'update', HOME, 'h2', {
        locale: undefined,
      });
      expect(log.indexOf('assertEntry:update')).toBeLessThan(log.indexOf('write:update'));
    });

    it('rolls the first write back when the written document is not the only one', async () => {
      firstDocument = null;
      others = 1;

      await expect(write(auth, HOME, { action: 'update', data: {} })).rejects.toBeInstanceOf(
        errors.NotFoundError
      );
      expect(log.slice(-1)).toEqual(['tx:rollback']);
    });

    it('refuses, and rolls back, a delete of none as a refused one: 404', async () => {
      firstDocument = null;

      await expect(write(auth, HOME, { action: 'delete' })).rejects.toBeInstanceOf(
        errors.NotFoundError
      );
      expect(documentsApi.delete).not.toHaveBeenCalled();
    });

    it('deletes the document of the type once its stored entry is checked', async () => {
      await write(auth, HOME, { action: 'delete', locale: 'fr' });

      expect(log).toEqual(['assertEntry:delete', 'write:delete']);
      expect(documentsApi.delete).toHaveBeenCalledWith({ documentId: 'h1', locale: 'fr' });
    });
  });

  describe('a delete for a subject-aware caller', () => {
    it('checks the stored entry in the locale it removes, then deletes: no transaction, and nothing for a refusal', async () => {
      await write(auth, ARTICLE, { action: 'delete', documentId: 'a1', locale: 'fr' });

      expect(log).toEqual(['assertEntry:delete', 'write:delete']);
      expect(deps.assertEntry).toHaveBeenCalledWith(auth, 'delete', ARTICLE, 'a1', {
        locale: 'fr',
      });
      expect(transaction).not.toHaveBeenCalled();

      documentsApi.delete.mockClear();
      deps.assertEntry.mockRejectedValue(new errors.NotFoundError('Not Found'));

      await expect(
        write(auth, ARTICLE, { action: 'delete', documentId: 'a1' })
      ).rejects.toBeInstanceOf(errors.NotFoundError);
      expect(documentsApi.delete).not.toHaveBeenCalled();
    });

    it('returns what the write returned', async () => {
      await expect(write(auth, ARTICLE, { action: 'delete', documentId: 'a1' })).resolves.toEqual({
        documentId: 'a1',
      });
    });
  });

  describe('for a caller that is not subject-aware', () => {
    beforeEach(() => {
      aware = false;
      deps.checker.filtersFor.mockReturnValue(DENY_ALL_FILTER);
    });

    it('writes what it always wrote: no create row, no transaction, no count, no lookup', async () => {
      localized = true;
      stored = 0;

      await write(auth, ARTICLE, { action: 'create', status: 'published', data: { title: 't' } });
      await write(auth, ARTICLE, {
        action: 'update',
        documentId: 'a1',
        locale: 'fr',
        status: 'published',
        data: { title: 't' },
      });
      await write(auth, ARTICLE, { action: 'delete', documentId: 'a1' });

      expect(documentsApi.create).toHaveBeenCalledWith({
        status: 'published',
        data: { title: 't', sanitized: true },
      });
      expect(documentsApi.update).toHaveBeenCalledWith({
        documentId: 'a1',
        locale: 'fr',
        status: 'published',
        data: { title: 't', sanitized: true },
      });
      expect(documentsApi.delete).toHaveBeenCalledWith({ documentId: 'a1' });
      expect(transaction).not.toHaveBeenCalled();
      expect(documentsApi.count).not.toHaveBeenCalled();
      expect(deps.checker.filtersFor).not.toHaveBeenCalled();
      expect(deps.assertWritten).not.toHaveBeenCalled();
      expect(deps.publishIfAllowed).not.toHaveBeenCalled();
      expect(dbQuery).not.toHaveBeenCalled();
    });

    it("hands a single type's first update to the writer with none to find, and only then looks for it", async () => {
      firstDocument = null;

      await write(auth, HOME, { action: 'update', data: {} });

      expect(documentsApi.create).toHaveBeenCalled();
      expect(transaction).not.toHaveBeenCalled();
      expect(dbQuery).toHaveBeenCalledTimes(1);
    });
  });

  describe('the hooks of the core controllers and GraphQL', () => {
    it('runs the query hook once the status is resolved, and the input hook after the stored entry is checked', async () => {
      const prepareQuery = vi.fn(async () => {
        log.push('prepareQuery');

        return { locale: 'fr', populate: 'tags' };
      });
      const prepareInput = vi.fn(async () => {
        log.push('prepareInput');

        return { title: 'hooked' };
      });

      await write(auth, ARTICLE, {
        action: 'update',
        documentId: 'a1',
        locale: 'ignored',
        prepareQuery,
        prepareInput,
      });

      expect(log.slice(0, 4)).toEqual([
        'resolveStatus',
        'prepareQuery',
        'assertEntry:update',
        'prepareInput',
      ]);
      expect(prepareQuery).toHaveBeenCalledWith({
        action: 'update',
        status: undefined,
        creates: false,
        documentId: 'a1',
      });
      // The stored entry is checked in the locale the sanitized query kept
      expect(deps.assertEntry).toHaveBeenCalledWith(auth, 'update', ARTICLE, 'a1', {
        locale: 'fr',
      });
      expect(documentsApi.update).toHaveBeenCalledWith({
        documentId: 'a1',
        locale: 'fr',
        populate: 'tags',
        data: { title: 'hooked' },
      });
      // The default validation does not run when the hook did it
      expect(validateInput).not.toHaveBeenCalled();
    });

    it('tells the hooks the status it resolved, and that an added locale creates', async () => {
      localized = true;
      stored = 0;
      resolved = { status: 'draft', publishAfterCreate: false };
      const prepareInput = vi.fn(async () => ({}));

      await write(auth, ARTICLE, {
        action: 'update',
        documentId: 'a1',
        locale: 'fr',
        prepareInput,
      });

      expect(prepareInput).toHaveBeenCalledWith({
        action: 'update',
        status: 'draft',
        creates: true,
        documentId: 'a1',
      });
    });

    it('writes with the writer it is given, which the default Document Service never sees', async () => {
      const writer = {
        create: vi.fn(async () => ({ documentId: 'w1', locale: 'en' })),
        update: vi.fn(async () => ({ documentId: 'a1', locale: 'en' })),
        delete: vi.fn(async () => ({ documentId: 'a1' })),
        read: vi.fn(async () => ({ documentId: 'w1', published: true })),
      };
      resolved = { status: 'draft', publishAfterCreate: true };
      deps.publishIfAllowed.mockResolvedValue(true);

      await expect(
        write(auth, ARTICLE, { action: 'create', writer, data: { title: 't' } })
      ).resolves.toEqual({ documentId: 'w1', published: true });
      await write(auth, ARTICLE, { action: 'update', documentId: 'a1', writer, data: {} });
      await write(auth, ARTICLE, { action: 'delete', documentId: 'a1', writer });

      expect(writer.create).toHaveBeenCalledWith({
        status: 'draft',
        data: { title: 't', sanitized: true },
      });
      expect(writer.read).toHaveBeenCalledWith('w1', { locale: 'en', status: 'published' });
      expect(writer.update).toHaveBeenCalledWith(
        'a1',
        expect.objectContaining({ status: 'draft' })
      );
      expect(writer.delete).toHaveBeenCalledWith('a1', {});
      expect(documentsApi.create).not.toHaveBeenCalled();
      expect(documentsApi.update).not.toHaveBeenCalled();
      expect(documentsApi.delete).not.toHaveBeenCalled();
    });

    it('hands the writer of a single type no document id to find its own', async () => {
      const writer = {
        create: vi.fn(),
        update: vi.fn(async () => ({ documentId: 'h1', locale: 'en' })),
        delete: vi.fn(),
        read: vi.fn(),
      };
      aware = false;

      await write(auth, HOME, { action: 'update', writer, data: {} });

      expect(writer.update).toHaveBeenCalledWith(undefined, expect.any(Object));
    });
  });
});
