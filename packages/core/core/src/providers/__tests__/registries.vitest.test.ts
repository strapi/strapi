import { describe, expect, test, vi } from 'vitest';
import type { Core } from '@strapi/types';

import registriesProvider from '../registries';
import { markDatabaseModelsBuilt } from '../../registries/database-models';

/** A fake app that keeps the registry factories the provider adds, and builds them on `get`. */
const createStrapi = () => {
  const factories: Record<string, () => unknown> = {};
  const strapi = {
    config: { get: (key: string) => (key === 'environment' ? 'development' : undefined) },
    log: { warn: vi.fn() },
    add(name: string, factory: unknown) {
      factories[name] = typeof factory === 'function' ? (factory as () => unknown) : () => factory;
      return strapi;
    },
    get: (name: string) => factories[name](),
  };

  return strapi as unknown as Core.Strapi;
};

describe('Registries provider', () => {
  test('gives the models registry the app, so a late model warns on its log', () => {
    const strapi = createStrapi();

    registriesProvider.init?.(strapi);
    markDatabaseModelsBuilt(strapi);
    strapi
      .get('models')
      .add({ uid: 'plugin::foo.job', singularName: 'job', tableName: 'jobs', attributes: {} });

    expect(strapi.log.warn).toHaveBeenCalledTimes(1);
  });

  test('gives the content types registry the app, so a late content type warns on its log', () => {
    const strapi = createStrapi();
    // createContentType reads the global app for the experimental firstPublishedAt flag
    vi.stubGlobal('strapi', strapi);

    registriesProvider.init?.(strapi);
    markDatabaseModelsBuilt(strapi);
    strapi.get('content-types').add('api::article', {
      article: {
        schema: {
          kind: 'collectionType',
          collectionName: 'articles',
          info: { singularName: 'article', pluralName: 'articles', displayName: 'article' },
          attributes: {},
        },
        actions: {},
        lifecycles: {},
      },
    });
    vi.unstubAllGlobals();

    expect(strapi.log.warn).toHaveBeenCalledTimes(1);
  });
});
