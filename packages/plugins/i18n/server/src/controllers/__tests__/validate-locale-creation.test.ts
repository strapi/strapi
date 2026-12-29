import { errors } from '@strapi/utils';
import validateLocaleCreation from '../validate-locale-creation';
import contentTypesServiceFactory from '../../services/content-types';

const { ApplicationError } = errors;

const setup = ({
  kind = 'collectionType',
  locales = ['en', 'fr'],
}: { kind?: string; locales?: string[] } = {}) => {
  const findByCode = jest.fn((code: string) =>
    Promise.resolve(locales.includes(code) ? { code } : null)
  );
  const getDefaultLocale = jest.fn(() => Promise.resolve('en'));
  const find = jest.fn(() => Promise.resolve(locales.map((code) => ({ code }))));
  const findMany = jest.fn(() => Promise.resolve(null));

  global.strapi = {
    getModel: jest.fn(() => ({
      uid: 'api::article.article',
      kind,
      pluginOptions: { i18n: { localized: true } },
    })),
    entityService: { findMany },
    plugins: {
      i18n: {
        services: {
          'content-types': contentTypesServiceFactory(),
          locales: { findByCode, find, getDefaultLocale },
        },
      },
    },
  } as any;

  return { findByCode, find, getDefaultLocale, findMany };
};

const createContext = ({ query = {}, body }: { query?: unknown; body?: unknown }): any => ({
  params: { model: 'api::article.article' },
  request: { query, body },
});

describe('validateLocaleCreation', () => {
  test('sets the requested locale on the body', async () => {
    const { findByCode } = setup();
    const ctx = createContext({ body: { title: 'Hello', locale: 'fr' } });
    const next = jest.fn();

    await validateLocaleCreation(ctx, next);

    expect(findByCode).toHaveBeenCalledWith('fr');
    expect(ctx.request.body.locale).toBe('fr');
    expect(next).toHaveBeenCalled();
  });

  test('reads the locale from the query first', async () => {
    const { findByCode } = setup();
    const ctx = createContext({ query: { locale: 'fr' }, body: { locale: 'en' } });
    const next = jest.fn();

    await validateLocaleCreation(ctx, next);

    expect(findByCode).toHaveBeenCalledWith('fr');
    expect(ctx.request.body.locale).toBe('fr');
  });

  test('uses the default locale when none is given', async () => {
    const { findByCode, getDefaultLocale } = setup();
    const ctx = createContext({ body: { title: 'Hello' } });
    const next = jest.fn();

    await validateLocaleCreation(ctx, next);

    expect(getDefaultLocale).toHaveBeenCalled();
    expect(findByCode).not.toHaveBeenCalled();
    expect(ctx.request.body.locale).toBe('en');
    expect(next).toHaveBeenCalled();
  });

  test('sets the locale on the query for single types', async () => {
    const { findMany } = setup({ kind: 'singleType' });
    const ctx = createContext({ body: { locale: 'fr' } });
    const next = jest.fn();

    await validateLocaleCreation(ctx, next);

    expect(findMany).toHaveBeenCalledWith('api::article.article', { locale: 'fr' });
    expect(ctx.request.query).toEqual({ locale: 'fr' });
    expect(next).toHaveBeenCalled();
  });

  test.each(['de', '*', 'all'])('rejects a locale that does not exist (%s)', async (locale) => {
    const { findByCode } = setup();
    const ctx = createContext({ body: { locale } });
    const next = jest.fn();

    await expect(validateLocaleCreation(ctx, next)).rejects.toThrow(
      new ApplicationError("This locale doesn't exist")
    );
    expect(findByCode).toHaveBeenCalledWith(locale);
    expect(next).not.toHaveBeenCalled();
  });

  test('sets a list of locales from the query on the body for bulk actions', async () => {
    const { find, findByCode } = setup();
    const ctx = createContext({ query: { locale: ['en', 'fr'] }, body: { documentIds: ['a'] } });
    const next = jest.fn();

    await validateLocaleCreation(ctx, next);

    expect(find).toHaveBeenCalled();
    expect(findByCode).not.toHaveBeenCalled();
    expect(ctx.request.body.locale).toEqual(['en', 'fr']);
    expect(next).toHaveBeenCalled();
  });

  test('rejects a list of locales holding one that does not exist', async () => {
    setup();
    const ctx = createContext({ query: { locale: ['en', 'de'] }, body: { documentIds: ['a'] } });
    const next = jest.fn();

    await expect(validateLocaleCreation(ctx, next)).rejects.toThrow(
      new ApplicationError("This locale doesn't exist")
    );
    expect(next).not.toHaveBeenCalled();
  });

  test.each([
    ['body', { body: { locale: { $ne: 'zz' } } }],
    ['body', { body: { locale: ['en', { $ne: 'zz' }] } }],
    ['body', { body: { locale: 1 } }],
    ['query', { query: { locale: { $ne: 'zz' } }, body: {} }],
    ['query', { query: { locale: ['en', ['fr']] }, body: {} }],
  ])('rejects a locale in the %s that is not a string', async (_source, input) => {
    const { find, findByCode } = setup();
    const ctx = createContext(input);
    const next = jest.fn();

    await expect(validateLocaleCreation(ctx, next)).rejects.toThrow(
      new ApplicationError("This locale doesn't exist")
    );
    expect(findByCode).not.toHaveBeenCalled();
    expect(find).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });
});
