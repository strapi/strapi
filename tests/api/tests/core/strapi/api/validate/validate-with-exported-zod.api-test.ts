// `strapi.contentAPI` is what these tests check: they call it in the server.
/**
 * API tests: schemas built with the exported Zod v4 from @strapi/utils (z)
 * are used and validated/sanitized correctly throughout the content API pipeline.
 * Covers happy paths and error cases for extra query and body params.
 */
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
import { fixtures, schemas } from './resources';

let ctx: TestApp;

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

const init = async () => {
  ctx = await setupApp({
    name: 'api-validate-validate-with-exported-zod',
    scaffold(app) {
      addSchemas(app);
      scaffoldFixtures(app);
      scaffoldServerScript(app, path.join(__dirname, 'server/validate-with-exported-zod.js'));
    },
  });

  await addFixtures();
};

const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
  runInServer<T>(ctx.server, 'validate-with-exported-zod', action, args);

type Options = { strictParams?: boolean; route?: string };

/** A route after `applyExtraParamsToRoutes()`, each Zod schema in it as its type. */
type AppliedRoute = {
  path: string;
  method: string;
  request?: { query?: Record<string, string>; body?: Record<string, string> };
};

/** `strapi.contentAPI.validate.query(query, contentType, options)` in the server. */
const validateQuery = (query: Record<string, unknown>, uid: UID.ContentType, options: Options) =>
  run('validateQuery', { uid, query, options });

/** `strapi.contentAPI.sanitize.query(query, contentType, options)` in the server. */
const sanitizeQuery = (query: Record<string, unknown>, uid: UID.ContentType, options: Options) =>
  run<Record<string, unknown>>('sanitizeQuery', { uid, query, options });

/** `strapi.contentAPI.validate.input(input, contentType, options)` in the server. */
const validateInput = (input: Record<string, unknown>, uid: UID.ContentType, options: Options) =>
  run('validateInput', { uid, input, options });

/** `strapi.contentAPI.sanitize.input(input, contentType, options)` in the server. */
const sanitizeInput = (input: Record<string, unknown>, uid: UID.ContentType, options: Options) =>
  run<Record<string, unknown>>('sanitizeInput', { uid, input, options });

describe('Content API – schemas from exported @strapi/utils z (Zod v4)', () => {
  beforeAll(async () => {
    await init();
  });

  afterAll(stopAllServers);

  describe('addQueryParams / addInputParams accept schemas from @strapi/utils', () => {
    it('addQueryParams accepts schema built with exported z and applyExtraParamsToRoutes succeeds', async () => {
      await run('addQueryParams', {
        params: 'exportedZodSearch: { schema: z.string().max(200).optional() }',
      });

      const route = 'GET /api/documents, request: { query: {} }';

      const applied = run<AppliedRoute[]>('applyExtraParamsToRoutes', { routes: [route] });

      await expect(applied).resolves.not.toThrow();
      const [appliedRoute] = await applied;
      expect(appliedRoute.request?.query).toHaveProperty('exportedZodSearch');
    });

    it('addInputParams composes and validates an exported z schema with an existing route schema', async () => {
      await run('addInputParams', {
        params:
          'exportedZodMetadata: { schema: z.object({ clientId: z.string().trim().min(1), enabled: z.boolean().default(true) }) }',
      });

      const route =
        "POST /api/documents, request: { body: { 'application/json': internalZ.object({ name: internalZ.string().min(1) }) } }";

      await run('applyExtraParamsToRoutes', { routes: [route] });

      expect(
        await run('parseBody', {
          route,
          body: {
            name: 'Document',
            exportedZodMetadata: { clientId: '  client-1  ' },
          },
        })
      ).toEqual({
        name: 'Document',
        exportedZodMetadata: { clientId: 'client-1', enabled: true },
      });

      const contentType: UID.ContentType = 'api::document.document';
      await expect(
        validateInput(
          {
            name: 'Document',
            exportedZodMetadata: { clientId: 'client-1' },
          },
          contentType,
          { strictParams: true, route }
        )
      ).resolves.not.toThrow();
      await expect(
        validateInput(
          {
            name: 'Document',
            exportedZodMetadata: { clientId: '' },
          },
          contentType,
          { strictParams: true, route }
        )
      ).rejects.toThrow();
    });
  });

  describe('validate.query with extra query params (exported z)', () => {
    const contentType: UID.ContentType = 'api::document.document';

    it('happy path: allows valid extra query param', async () => {
      const route = 'query: { search: z.string().max(500) }';
      const query = { filters: { id: 1 }, search: 'valid-search' };

      await expect(
        validateQuery(query, contentType, { strictParams: true, route })
      ).resolves.not.toThrow();
    });

    it('error case: throws when extra query param fails validation', async () => {
      const route = 'query: { searchFail: z.string() }';
      const query = { filters: { id: 1 }, searchFail: 123 };

      await expect(
        validateQuery(query, contentType, { strictParams: true, route })
      ).rejects.toThrow();
    });

    it('error case: throws when string schema gets number', async () => {
      const route = "query: { tag: z.enum(['a', 'b']) }";
      const query = { filters: { id: 1 }, tag: 'c' };

      await expect(
        validateQuery(query, contentType, { strictParams: true, route })
      ).rejects.toThrow();
    });
  });

  describe('sanitize.query with extra query params (exported z)', () => {
    const contentType: UID.ContentType = 'api::document.document';

    it('happy path: sanitizes extra query param with transform', async () => {
      const route = 'query: { searchSanitize: z.string().transform((s) => s.trim()) }';
      const query = { filters: { id: 1 }, searchSanitize: '  bar  ' };

      const result = await sanitizeQuery(query, contentType, {
        strictParams: true,
        route,
      });

      expect(result.searchSanitize).toBe('bar');
      expect(result.filters).toEqual({ id: 1 });
    });

    it('error case: removes extra param when safeParse fails', async () => {
      const route = 'query: { badNumber: z.number() }';
      const query = { filters: { id: 1 }, badNumber: 'not-a-number' };

      const result = await sanitizeQuery(query, contentType, {
        strictParams: true,
        route,
      });

      expect(result).not.toHaveProperty('badNumber');
      expect(result.filters).toEqual({ id: 1 });
    });
  });

  describe('validate.input with extra body params (exported z)', () => {
    const contentType: UID.ContentType = 'api::document.document';

    it('happy path: allows valid extra body param', async () => {
      const route = 'body: { name: z.string(), clientMutationId: z.string().optional() }';
      const input = { name: 'string attr', clientMutationId: 'abc-123' };

      await expect(
        validateInput(input, contentType, { strictParams: true, route })
      ).resolves.not.toThrow();
    });

    it('error case: throws when extra body param fails validation', async () => {
      const route = 'body: { name: z.string(), clientMutationIdFail: z.string() }';
      const input = { name: 'string attr', clientMutationIdFail: 123 };

      await expect(
        validateInput(input, contentType, { strictParams: true, route })
      ).rejects.toThrow();
    });
  });

  describe('sanitize.input with extra body params (exported z)', () => {
    const contentType: UID.ContentType = 'api::document.document';

    it('happy path: keeps and transforms extra body param', async () => {
      const route =
        'body: { name: z.string(), clientMutationId: z.string().transform((s) => s.trim()) }';
      const input = { name: 'string attr', clientMutationId: '  bar  ' };

      const result = await sanitizeInput(input, contentType, {
        strictParams: true,
        route,
      });

      expect(result).toHaveProperty('name', 'string attr');
      expect(result).toHaveProperty('clientMutationId', 'bar');
    });

    it('error case: removes extra body param when safeParse fails', async () => {
      const route = 'body: { name: z.string(), clientMutationIdEmpty: z.string().min(1) }';
      const input = { name: 'string attr', clientMutationIdEmpty: '' };

      const result = await sanitizeInput(input, contentType, {
        strictParams: true,
        route,
      });

      expect(result).toHaveProperty('name', 'string attr');
      expect(result).not.toHaveProperty('clientMutationIdEmpty');
    });
  });
});
