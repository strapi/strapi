import { afterEach, describe, expect, it } from 'vitest';

import buildApiEndpointPath from '../helpers/build-api-endpoint-path';
import buildComponentSchema from '../helpers/build-component-schema';

import type { Api } from '../../types';

const findRoute = {
  method: 'GET',
  path: '/restaurants',
  handler: 'api::restaurant.restaurant.find',
};

const restaurant: Api = { name: 'restaurant', getter: 'api', ctNames: ['restaurant'] };

const setStrapi = (router: unknown) => {
  global.strapi = {
    apis: { restaurant: { routes: { restaurant: router } } },
    api(name: string) {
      return this.apis[name];
    },
    contentType: () => ({
      info: { singularName: 'restaurant', pluralName: 'restaurants' },
      kind: 'collectionType',
      attributes: { name: { type: 'string' } },
    }),
  } as any;
};

describe('Documentation plugin | API router forms', () => {
  afterEach(() => {
    global.strapi = {} as any;
  });

  describe('an API router exported as an array of routes', () => {
    it('documents the paths of its routes', () => {
      setStrapi([findRoute]);

      const paths = buildApiEndpointPath(restaurant);

      expect(Object.keys(paths)).toEqual(['/restaurants']);
      expect(paths).toHaveProperty(['/restaurants', 'get', 'tags'], ['Restaurant']);
    });

    it('builds the component schemas of its content type', () => {
      setStrapi([findRoute]);

      const schemas = buildComponentSchema(restaurant);

      expect(schemas).toHaveProperty('RestaurantListResponse');
    });
  });

  describe('an API router object without routes', () => {
    it('documents no paths', () => {
      setStrapi({});

      expect(buildApiEndpointPath(restaurant)).toEqual({});
    });

    it('builds the component schemas without a list response', () => {
      setStrapi({});

      const schemas = buildComponentSchema(restaurant);

      expect(schemas).toHaveProperty('RestaurantResponse');
      expect(schemas).not.toHaveProperty('RestaurantListResponse');
    });
  });
});
