// `strapi.contentAPI.sanitize.input()` and `.query()` are what these tests check: they call them in the server.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type App,
} from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../../helpers';
import { createFixtures, scaffoldFixtures, type Fixture } from '../../utils/fixtures';
import { fixtures, schemas } from '../validate/resources';

interface SanitizeOptions {
  strictParams?: boolean;
  /** A route of `server/sanitize-input.js`, by the source of its body schema. */
  route?: string;
}

let ctx: TestApp;

/** `strapi.contentAPI.sanitize`, run in the server. */
const sanitize = {
  input: <T>(input: T, contentType: UID.ContentType, options?: SanitizeOptions) =>
    runInServer<T>(ctx.server, 'sanitize-input', 'sanitizeInput', {
      uid: contentType,
      input,
      options,
    }),
  query: <T>(query: T, contentType: UID.ContentType, options?: SanitizeOptions) =>
    runInServer<T>(ctx.server, 'sanitize-input', 'sanitizeQuery', {
      uid: contentType,
      query,
      options,
    }),
};

const addSchemas = (app: App) => {
  for (const component of Object.values(schemas.components)) {
    scaffoldComponent(app, component);
  }

  for (const contentType of Object.values(schemas['content-types'])) {
    scaffoldContentType(app, contentType);
  }
};

const addFixtures = async () => {
  const creationOrder: UID.ContentType[] = ['api::relation.relation', 'api::document.document'];
  const created: Record<string, Fixture[]> = {};

  for (const uid of creationOrder) {
    const fixture = fixtures['content-types'][uid];
    const schema = schemas['content-types'][uid];

    created[schema.singularName] = await createFixtures(
      ctx.server,
      uid,
      typeof fixture === 'function' ? fixture(created) : fixture
    );
  }
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'api-sanitize-sanitize-input',
    scaffold(app) {
      addSchemas(app);
      scaffoldFixtures(app);
      scaffoldServerScript(app, path.join(__dirname, 'server/sanitize-input.js'));
    },
  });

  await addFixtures();
});

afterAll(stopAllServers);

describe('Core API - Sanitize Input', () => {
  describe('strictParams option', () => {
    const contentType: UID.ContentType = 'api::document.document';

    describe('Default behavior (strictParams: false)', () => {
      it('should keep unrecognized fields when option is not provided', async () => {
        const input = {
          name: 'string attr',
          unrecognizedField: 'should be kept',
          anotherUnrecognizedField: 123,
        };

        const sanitized = await sanitize.input(input, contentType);

        expect(sanitized).toHaveProperty('name');
        expect(sanitized).toHaveProperty('unrecognizedField');
        expect(sanitized).toHaveProperty('anotherUnrecognizedField');
        expect(sanitized.unrecognizedField).toBe('should be kept');
        expect(sanitized.anotherUnrecognizedField).toBe(123);
      });

      it('should keep unrecognized fields when option is explicitly false', async () => {
        const input = {
          name: 'string attr',
          unrecognizedField: 'should be kept',
        };

        const sanitized = await sanitize.input(input, contentType, {
          strictParams: false,
        });

        expect(sanitized).toHaveProperty('name');
        expect(sanitized).toHaveProperty('unrecognizedField');
        expect(sanitized.unrecognizedField).toBe('should be kept');
      });
    });

    describe('With strictParams: true', () => {
      it('should remove unrecognized fields at root level', async () => {
        const input = {
          name: 'string attr',
          unrecognizedField: 'should be removed',
        };

        const sanitized = await sanitize.input(input, contentType, {
          strictParams: true,
        });

        expect(sanitized).toHaveProperty('name');
        expect(sanitized).not.toHaveProperty('unrecognizedField');
        expect(sanitized.name).toBe('string attr');
      });

      it('should remove multiple unrecognized fields', async () => {
        const input = {
          name: 'string attr',
          unrecognizedField1: 'should be removed',
          unrecognizedField2: 'should also be removed',
          unrecognizedField3: 123,
        };

        const sanitized = await sanitize.input(input, contentType, {
          strictParams: true,
        });

        expect(sanitized).toHaveProperty('name');
        expect(sanitized).not.toHaveProperty('unrecognizedField1');
        expect(sanitized).not.toHaveProperty('unrecognizedField2');
        expect(sanitized).not.toHaveProperty('unrecognizedField3');
      });

      it('should keep recognized fields', async () => {
        const input = {
          name: 'string attr',
          name_private: 'private name',
        };

        const sanitized = await sanitize.input(input, contentType, {
          strictParams: true,
        });

        expect(sanitized).toHaveProperty('name');
        expect(sanitized).toHaveProperty('name_private');
        expect(sanitized.name).toBe('string attr');
        expect(sanitized.name_private).toBe('private name');
      });

      it('should still remove non-writable attributes', async () => {
        const input = {
          name: 'string attr',
          name_non_writable: 'should be removed',
          unrecognizedField: 'should also be removed',
        };

        const sanitized = await sanitize.input(input, contentType, {
          strictParams: true,
        });

        expect(sanitized).toHaveProperty('name');
        expect(sanitized).not.toHaveProperty('name_non_writable');
        expect(sanitized).not.toHaveProperty('unrecognizedField');
      });

      it('should still remove ID fields', async () => {
        const input = {
          name: 'string attr',
          id: 123,
          documentId: 'some-doc-id',
          unrecognizedField: 'should be removed',
        };

        const sanitized = await sanitize.input(input, contentType, {
          strictParams: true,
        });

        expect(sanitized).toHaveProperty('name');
        expect(sanitized).not.toHaveProperty('id');
        expect(sanitized).not.toHaveProperty('documentId');
        expect(sanitized).not.toHaveProperty('unrecognizedField');
      });

      it('should handle arrays of inputs', async () => {
        const input = [
          {
            name: 'first',
            unrecognizedField: 'should be removed',
          },
          {
            name: 'second',
            unrecognizedField: 'should also be removed',
          },
        ];

        const sanitized = await sanitize.input(input, contentType, {
          strictParams: true,
        });

        expect(Array.isArray(sanitized)).toBe(true);
        expect(sanitized).toHaveLength(2);
        expect(sanitized[0]).toHaveProperty('name');
        expect(sanitized[0]).not.toHaveProperty('unrecognizedField');
        expect(sanitized[1]).toHaveProperty('name');
        expect(sanitized[1]).not.toHaveProperty('unrecognizedField');
      });

      it('should handle nested unrecognized fields in relations', async () => {
        const input = {
          name: 'string attr',
          relations: [
            {
              id: 1,
              unrecognizedNestedField: 'should be removed',
            },
          ],
        };

        const sanitized = await sanitize.input(input, contentType, {
          strictParams: true,
        });

        expect(sanitized).toHaveProperty('name');
        expect(sanitized).toHaveProperty('relations');
        expect(Array.isArray(sanitized.relations)).toBe(true);
        expect(sanitized.relations[0]).toHaveProperty('id');
        expect(sanitized.relations[0]).not.toHaveProperty('unrecognizedNestedField');
      });

      it('should allow special relation reordering fields', async () => {
        const input = {
          name: 'string attr',
          relations: {
            connect: [{ id: 1 }],
            disconnect: [{ id: 2 }],
            unrecognizedField: 'should be removed',
          },
        };

        const sanitized = await sanitize.input(input, contentType, {
          strictParams: true,
        });

        expect(sanitized).toHaveProperty('name');
        expect(sanitized).toHaveProperty('relations');
        expect(sanitized.relations).toHaveProperty('connect');
        expect(sanitized.relations).toHaveProperty('disconnect');
        expect(sanitized.relations).not.toHaveProperty('unrecognizedField');
      });
    });

    describe('route.request.body (extra body params)', () => {
      it('keeps extra body param from route when strictParams: true and Zod parses', async () => {
        const route =
          'body: { name: z.string(), clientMutationId: z.string().transform((s) => s.trim()) }';

        const input = { name: 'string attr', clientMutationId: '  bar  ' };
        const result = await sanitize.input(input, contentType, {
          strictParams: true,
          route,
        });

        expect(result).toHaveProperty('name', 'string attr');
        expect(result).toHaveProperty('clientMutationId', 'bar');
      });

      it('removes extra body param when Zod safeParse fails', async () => {
        const route = 'body: { name: z.string(), clientMutationIdEmpty: z.string().min(1) }';

        const input = { name: 'string attr', clientMutationIdEmpty: '' };
        const result = await sanitize.input(input, contentType, {
          strictParams: true,
          route,
        });

        expect(result).toHaveProperty('name', 'string attr');
        expect(result).not.toHaveProperty('clientMutationIdEmpty');
      });
    });

    describe('Query - top-level unrecognized fields', () => {
      describe('Default behavior (strictParams: false)', () => {
        it('should keep unrecognized top-level query params but drop raw database keys when option is not provided', async () => {
          const query = {
            filters: { name: { $eq: 'test' } },
            where: { updatedBy: { password: { $startsWith: 'x' } } },
            someUnknownKey: 'ignored',
          };

          const sanitized = await sanitize.query(query, contentType);

          expect(sanitized).toHaveProperty('filters');
          expect(sanitized).toHaveProperty('someUnknownKey');
          // Raw database keys (where, data, select, orderBy, offset, groupBy) are dropped in every mode
          expect(sanitized).not.toHaveProperty('where');
        });

        it('should drop raw database keys when option is explicitly false', async () => {
          const query = {
            sort: { name: 'asc' },
            where: { createdBy: { id: 1 } },
            orderBy: { password: 'asc' },
            select: ['password'],
            groupBy: ['password'],
            someUnknownKey: 'kept',
          };

          const sanitized = await sanitize.query(query, contentType, {
            strictParams: false,
          });

          expect(sanitized).toHaveProperty('sort');
          expect(sanitized).toHaveProperty('someUnknownKey', 'kept');
          expect(sanitized).not.toHaveProperty('where');
          expect(sanitized).not.toHaveProperty('orderBy');
          expect(sanitized).not.toHaveProperty('select');
          expect(sanitized).not.toHaveProperty('groupBy');
        });
      });

      describe('With strictParams: true', () => {
        it('should remove unrecognized top-level query params', async () => {
          const query = {
            filters: { name: { $eq: 'test' } },
            where: { updatedBy: { password: { $startsWith: 'x' } } },
            someUnknownKey: 'ignored',
          };

          const sanitized = await sanitize.query(query, contentType, {
            strictParams: true,
          });

          expect(sanitized).toHaveProperty('filters');
          expect(sanitized).not.toHaveProperty('where');
          expect(sanitized).not.toHaveProperty('someUnknownKey');
        });

        it('should keep only allowed query param keys', async () => {
          const query = {
            sort: { name: 'asc' },
            fields: ['name'],
            filters: { name: { $eq: 'a' } },
            populate: ['relation'],
            page: 1,
            pageSize: 10,
            where: { id: 1 },
            unknownParam: 'strip',
          };

          const sanitized = await sanitize.query(query, contentType, {
            strictParams: true,
          });

          expect(sanitized).toHaveProperty('sort');
          expect(sanitized).toHaveProperty('fields');
          expect(sanitized).toHaveProperty('filters');
          expect(sanitized).toHaveProperty('populate');
          expect(sanitized).toHaveProperty('page');
          expect(sanitized).toHaveProperty('pageSize');
          expect(sanitized).not.toHaveProperty('where');
          expect(sanitized).not.toHaveProperty('unknownParam');
        });
      });
    });
  });
});
