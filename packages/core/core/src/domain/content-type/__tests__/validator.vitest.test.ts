import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createContentType } from '../index';

const baseSchema = {
  info: {
    displayName: 'Article',
    singularName: 'article',
    pluralName: 'articles',
  },
  options: {
    draftAndPublish: false,
  },
  attributes: {} as Record<string, unknown>,
};

const wrap = (schema: typeof baseSchema) => ({
  schema,
  actions: {},
  lifecycles: {},
});

describe('createContentType - draft and publish reserved attribute names', () => {
  beforeEach(() => {
    global.strapi = {
      log: {
        warn: vi.fn(),
      },
      config: {
        get: vi.fn().mockReturnValue(false),
      },
    } as any;
  });

  it('warns when a `status` attribute exists and draftAndPublish is enabled', () => {
    const uid = 'api::article.article';
    const data = wrap({
      ...baseSchema,
      options: { draftAndPublish: true },
      attributes: {
        status: { type: 'string' },
      },
    });

    expect(() => createContentType(uid, data)).not.toThrow();
    expect(strapi.log.warn).toHaveBeenCalledTimes(1);
    expect(strapi.log.warn).toHaveBeenCalledWith(
      expect.stringMatching(/status.*draftAndPublish|draftAndPublish.*status/i)
    );
    expect(strapi.log.warn).toHaveBeenCalledWith(expect.stringContaining(uid));
  });

  it('does not warn for a `status` attribute when draftAndPublish is disabled', () => {
    const data = wrap({
      ...baseSchema,
      options: { draftAndPublish: false },
      attributes: {
        status: { type: 'string' },
      },
    });

    expect(() => createContentType('api::article.article', data)).not.toThrow();
    expect(strapi.log.warn).not.toHaveBeenCalled();
  });

  it('does not warn for non-reserved attributes when draftAndPublish is enabled', () => {
    const data = wrap({
      ...baseSchema,
      options: { draftAndPublish: true },
      attributes: {
        title: { type: 'string' },
      },
    });

    expect(() => createContentType('api::article.article', data)).not.toThrow();
    expect(strapi.log.warn).not.toHaveBeenCalled();
  });

  it('matches reserved names case-insensitively via snake_case', () => {
    const data = wrap({
      ...baseSchema,
      options: { draftAndPublish: true },
      attributes: {
        Status: { type: 'string' },
      },
    });

    expect(() => createContentType('api::article.article', data)).not.toThrow();
    expect(strapi.log.warn).toHaveBeenCalledTimes(1);
  });

  it('does not warn for always-reserved names so internal CTs (e.g. release-action.locale) keep working', () => {
    const data = wrap({
      ...baseSchema,
      options: { draftAndPublish: false },
      attributes: {
        locale: { type: 'string' },
      },
    });

    expect(() => createContentType('api::release-action.release-action', data)).not.toThrow();
    expect(strapi.log.warn).not.toHaveBeenCalled();
  });
});

describe('createContentType - experimental schema keys', () => {
  beforeEach(() => {
    global.strapi = {
      log: {
        warn: vi.fn(),
      },
      config: {
        get: vi.fn().mockReturnValue(false),
      },
    } as any;
  });

  it('keeps indexes and foreignKeys on __schema__ so the content-type builder can write them back', () => {
    const indexes = [{ name: 'articles_slug_idx', columns: ['slug'] }];
    const foreignKeys = [{ name: 'articles_author_fk', columns: ['author_id'] }];

    const result = createContentType('api::article.article', {
      schema: {
        ...baseSchema,
        collectionName: 'articles',
        indexes,
        foreignKeys,
      } as any,
      actions: {},
      lifecycles: {},
    }) as { __schema__: { indexes?: unknown; foreignKeys?: unknown } };

    expect(result.__schema__.indexes).toEqual(indexes);
    expect(result.__schema__.foreignKeys).toEqual(foreignKeys);
  });
});

describe('createContentType - enumeration values and GraphQL names', () => {
  beforeEach(() => {
    global.strapi = {
      log: {
        warn: vi.fn(),
      },
      config: {
        get: vi.fn().mockReturnValue(false),
      },
    } as any;
  });

  const withEnum = (values: string[]) =>
    wrap({
      ...baseSchema,
      attributes: {
        flag: { type: 'enumeration', enum: values },
      },
    }) as any;

  it('accepts GraphQL reserved words as values', () => {
    expect(() =>
      createContentType('api::article.article', withEnum(['true', 'false', 'null']))
    ).not.toThrow();
  });

  it('rejects a reserved word that collides with its GraphQL name', () => {
    expect(() => createContentType('api::article.article', withEnum(['true', 'TRUE']))).toThrow(
      /collide when normalized: TRUE/
    );
  });
});
