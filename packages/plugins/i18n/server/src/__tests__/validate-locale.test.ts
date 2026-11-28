import type { Struct } from '@strapi/types';
import { errors } from '@strapi/utils';
import { validateLocaleMiddleware } from '../validate-locale';
import { getService } from '../utils';

jest.mock('../utils', () => ({
  getService: jest.fn(),
}));

const getServiceMock = getService as jest.Mock;

const findByCode = jest.fn();
const isLocalizedContentType = jest.fn();

const contentType = {
  uid: 'api::article.article',
  modelType: 'contentType',
  modelName: 'article',
  globalId: 'Article',
  kind: 'collectionType',
  info: { singularName: 'article', pluralName: 'articles', displayName: 'Article' },
  attributes: {},
} satisfies Struct.ContentTypeSchema;

const entry = { id: 1, documentId: 'doc-1' };

const run = (context: Record<string, unknown>) => {
  const next = jest.fn(async () => entry);
  const result = validateLocaleMiddleware({ contentType, ...context } as any, next);

  return { next, result };
};

describe('i18n validate locale document middleware', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    isLocalizedContentType.mockReturnValue(true);
    findByCode.mockImplementation(async (code: string) =>
      ['en', 'fr'].includes(code) ? { id: 1, code } : null
    );
    getServiceMock.mockImplementation((name: string) => {
      if (name === 'locales') return { findByCode };
      if (name === 'content-types') return { isLocalizedContentType };
      return undefined;
    });
  });

  it.each(['create', 'update'])('rejects %s in a locale that does not exist', async (action) => {
    const { next, result } = run({ action, params: { locale: '123', data: {} } });

    await expect(result).rejects.toThrow(errors.ValidationError);
    await expect(result).rejects.toThrow("This locale doesn't exist");
    expect(findByCode).toHaveBeenCalledWith('123');
    expect(next).not.toHaveBeenCalled();
  });

  it.each(['create', 'update'])('allows %s in an existing locale', async (action) => {
    const { next, result } = run({ action, params: { locale: 'fr', data: {} } });

    await expect(result).resolves.toEqual(entry);
    expect(findByCode).toHaveBeenCalledWith('fr');
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('lets the default locale apply when no locale is given', async () => {
    const { next, result } = run({ action: 'create', params: { data: {} } });

    await expect(result).resolves.toEqual(entry);
    expect(findByCode).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('ignores the locale on content types that are not localized', async () => {
    isLocalizedContentType.mockReturnValue(false);

    const { next, result } = run({ action: 'create', params: { locale: '123', data: {} } });

    await expect(result).resolves.toEqual(entry);
    expect(findByCode).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('does not check the locale on actions that do not write it', async () => {
    const { next, result } = run({ action: 'findMany', params: { locale: '123' } });

    await expect(result).resolves.toEqual(entry);
    expect(findByCode).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });
});
