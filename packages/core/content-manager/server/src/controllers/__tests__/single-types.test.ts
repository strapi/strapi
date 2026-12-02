// @ts-expect-error - test helper
// eslint-disable-next-line import/no-relative-packages
import createContext from '../../../../../../../tests/helpers/create-context';
import controller from '../single-types';
import { getDocumentLocaleAndStatus } from '../validation/dimensions';

jest.mock('../validation/dimensions', () => ({
  // Derives the locale from its input like the real helper, so the tests show where the
  // controller reads the locale from.
  getDocumentLocaleAndStatus: jest.fn(async (input: any) => ({ locale: input?.locale ?? 'en' })),
}));

jest.mock('../utils/metadata', () => ({
  formatDocumentWithMetadata: jest.fn(async (_checker: any, _model: any, doc: any) => ({
    data: doc,
    meta: {},
  })),
}));

const USER = { id: 7 };
const SANITIZED_BODY = { headline: 'BH' };
const POPULATE = { tags: true };

const setup = ({ documentExists }: { documentExists: boolean }) => {
  const create = jest.fn().mockResolvedValue({ documentId: 'doc-1', ...SANITIZED_BODY });
  const update = jest.fn().mockResolvedValue({ documentId: 'doc-1', ...SANITIZED_BODY });
  const findMany = jest.fn().mockResolvedValue(documentExists ? [{ documentId: 'doc-1' }] : []);
  const publish = jest.fn().mockResolvedValue([{ documentId: 'doc-1', ...SANITIZED_BODY }]);

  // Models the sanitizeQuery from before raw database keys were dropped: every key, including
  // `data`, is passed through untouched. This is on purpose, to show the controller is safe by
  // itself and does not rely on the sanitizer to drop write keys.
  const sanitizedQueryUpdate = jest.fn(async (query: any) => ({ ...query }));
  const sanitizeCreateInput = jest.fn().mockResolvedValue(SANITIZED_BODY);
  const sanitizeUpdateInput = jest.fn(() => jest.fn().mockResolvedValue(SANITIZED_BODY));

  const permissionChecker = {
    can: { create: jest.fn().mockReturnValue(true), update: jest.fn().mockReturnValue(true) },
    cannot: {
      create: jest.fn().mockReturnValue(false),
      update: jest.fn().mockReturnValue(false),
      publish: jest.fn().mockReturnValue(false),
    },
    sanitizedQuery: { update: sanitizedQueryUpdate, publish: sanitizedQueryUpdate },
    sanitizeCreateInput,
    sanitizeUpdateInput,
    sanitizeOutput: jest.fn(async (doc: any) => doc),
  };

  const populateBuilder: any = {
    populateFromQuery: jest.fn().mockReturnThis(),
    populateDeep: jest.fn().mockReturnThis(),
    countRelations: jest.fn().mockReturnThis(),
    withPopulateOverride: jest.fn().mockReturnThis(),
    build: jest.fn().mockResolvedValue(POPULATE),
  };

  global.strapi = {
    db: {
      transaction: jest.fn(async (cb: any) => cb()),
      query: jest.fn().mockReturnValue({
        findOne: jest.fn().mockResolvedValue(documentExists ? { documentId: 'doc-1' } : null),
      }),
    },
    getModel: jest.fn().mockReturnValue({ attributes: {} }),
    localization: { isLocalizedContentType: jest.fn().mockReturnValue(false) },
    plugins: {
      'content-manager': {
        services: {
          'permission-checker': { create: jest.fn().mockReturnValue(permissionChecker) },
          'populate-builder': () => populateBuilder,
          'document-manager': { create, update, findMany, publish },
          'document-metadata': {
            getMetadata: jest.fn().mockResolvedValue({ availableLocales: [], availableStatus: [] }),
            formatDocumentWithMetadata: jest.fn(async (_m: any, doc: any) => ({
              data: doc,
              meta: {},
            })),
          },
        },
      },
    },
  } as any;

  return { create, update, publish, sanitizeCreateInput };
};

const createCtx = (query: Record<string, unknown>, body: Record<string, unknown> = {}) =>
  createContext(
    {
      params: { model: 'api::homepage.homepage' },
      query,
      body: { headline: 'BH', internalNote: 'from body', ...body },
    },
    { state: { user: USER, userAbility: {} } }
  );

describe('single-types controller createOrUpdate', () => {
  it('create path uses only the sanitized body as data and ignores client query data', async () => {
    const { create, update, sanitizeCreateInput } = setup({ documentExists: false });
    const ctx = createCtx({ data: { internalNote: 'INJ', headline: 'QH' } });

    await controller.createOrUpdate(ctx);

    expect(update).not.toHaveBeenCalled();
    expect(sanitizeCreateInput).toHaveBeenCalledWith(ctx.request.body);
    expect(create).toHaveBeenCalledTimes(1);

    const [model, params] = create.mock.calls[0];
    expect(model).toBe('api::homepage.homepage');
    expect(params.data).toEqual({ ...SANITIZED_BODY, createdBy: USER.id, updatedBy: USER.id });
    expect(params.data.internalNote).toBeUndefined();
    expect(params.locale).toBe('en');
  });

  it('create path does not forward client query keys other than the allowed ones', async () => {
    const { create } = setup({ documentExists: false });
    const ctx = createCtx({
      data: { internalNote: 'INJ' },
      filters: { id: 1 },
      status: 'published',
      foo: 'bar',
    });

    await controller.createOrUpdate(ctx);

    const [, params] = create.mock.calls[0];
    expect(Object.keys(params).sort()).toEqual(expect.arrayContaining(['data', 'locale']));
    expect(params).not.toHaveProperty('foo');
    expect(params).not.toHaveProperty('filters');
    expect(params).not.toHaveProperty('status');
    for (const key of Object.keys(params)) {
      expect(['data', 'locale', 'populate']).toContain(key);
    }
  });

  it('create path reads the locale from the body and does not pass populate', async () => {
    const { create } = setup({ documentExists: false });
    const ctx = createCtx({ locale: 'de', populate: ['tags'] }, { locale: 'fr' });

    await controller.createOrUpdate(ctx);

    expect(getDocumentLocaleAndStatus).toHaveBeenCalledWith(ctx.request.body, ctx.params.model);
    expect(getDocumentLocaleAndStatus).not.toHaveBeenCalledWith(
      ctx.request.query,
      expect.anything()
    );

    const [, params] = create.mock.calls[0];
    expect(params.locale).toBe('fr');
    expect(params.populate).toBeUndefined();
  });

  it('update path calls update with the sanitized body and ignores client query data', async () => {
    const { create, update } = setup({ documentExists: true });
    const ctx = createCtx({ data: { internalNote: 'INJ' } });

    await controller.createOrUpdate(ctx);

    expect(create).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    const [documentId, model, params] = update.mock.calls[0];
    expect(documentId).toBe('doc-1');
    expect(model).toBe('api::homepage.homepage');
    expect(params.data).toEqual({ ...SANITIZED_BODY, updatedBy: USER.id });
    expect(params.data.internalNote).toBeUndefined();
    expect(params.locale).toBe('en');
  });
});

describe('single-types controller publish', () => {
  it('creates the document from the sanitized body only when none exists', async () => {
    const { create, update, publish } = setup({ documentExists: false });
    const ctx = createCtx({ data: { internalNote: 'INJ', headline: 'QH' }, foo: 'bar' });

    await controller.publish(ctx);

    expect(update).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);

    const [model, params] = create.mock.calls[0];
    expect(model).toBe('api::homepage.homepage');
    expect(params.data).toEqual({ ...SANITIZED_BODY, createdBy: USER.id, updatedBy: USER.id });
    expect(params).not.toHaveProperty('foo');
    for (const key of Object.keys(params)) {
      expect(['data', 'locale', 'populate']).toContain(key);
    }

    expect(publish).toHaveBeenCalledWith('doc-1', 'api::homepage.homepage', { locale: 'en' });
  });

  it('creates with the populate built from the sanitized query and the locale from the body', async () => {
    const { create, publish } = setup({ documentExists: false });
    const ctx = createCtx({ locale: 'de', populate: ['tags'] }, { locale: 'fr' });

    await controller.publish(ctx);

    expect(getDocumentLocaleAndStatus).toHaveBeenCalledWith(ctx.request.body, ctx.params.model);
    expect(getDocumentLocaleAndStatus).not.toHaveBeenCalledWith(
      ctx.request.query,
      expect.anything()
    );

    const [, params] = create.mock.calls[0];
    expect(params.populate).toEqual(POPULATE);
    expect(params.locale).toBe('fr');
    expect(publish).toHaveBeenCalledWith('doc-1', 'api::homepage.homepage', { locale: 'fr' });
  });
});
