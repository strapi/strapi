import type { UID } from '@strapi/types';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldComponent,
  scaffoldConfig,
  scaffoldContentType,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';
import {
  createMcpClient,
  type AdminPermission,
  type AdminToken,
  type JsonRpcResponse,
} from './utils/mcp-client';

/**
 * End-to-end coverage for the MCP relation-shaping output boundary:
 *  - populated relations are reduced to identity-only shape (no leaked target fields);
 *  - to-many relations (including `morphToMany`) return ARRAYS, and the outputSchema
 *    advertised in tools/list declares the same cardinality (the MCP TS SDK does not
 *    validate structuredContent server-side; strict clients validate against tools/list,
 *    so declared-vs-runtime drift breaks them);
 *  - `localizations[].status` is computed BEFORE shaping strips `publishedAt`/`updatedAt`
 *    (calculate, then strip), so it matches what the admin Content Manager shows;
 *  - the `locale` input advertised in tools/list follows the localization provider.
 */

const TARGET_UID: UID.ContentType = 'api::mcp-shape-target.mcp-shape-target';
const SOURCE_UID: UID.ContentType = 'api::mcp-shape-source.mcp-shape-source';
const LOCALIZED_UID: UID.ContentType = 'api::mcp-shape-localized.mcp-shape-localized';
// Dynamic-zone component carrying a relation, so nested `populate` under `on` (the
// canonical dynamic-zone/morph fragment shape) has something real to inline against.
const HERO_UID: UID.Component = 'mcp-shape-blocks.hero';

const CM_READ_ACTION = 'plugin::content-manager.explorer.read';

const EXTRA_LOCALES = [
  { code: 'fr', name: 'French (fr)' },
  { code: 'it', name: 'Italian (it)' },
];

// Identity-only relation shape at the MCP output boundary.
const IDENTITY_KEYS = ['documentId', 'locale', '__type', 'status'];

type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  enum?: string[];
  default?: unknown;
  description?: string;
};

type Document = { id: number; documentId: string };

describe('MCP content-manager relation shaping (api)', () => {
  let ctx: TestApp;
  let rq: Client;
  let mcp: ReturnType<typeof createMcpClient>;
  let tokenCount = 0;

  const deleteAllAdminTokens = async () => {
    await queryDb(ctx.server, 'admin::api-token', 'deleteMany', { where: { kind: 'admin' } });
  };

  const deleteAllDocuments = async () => {
    await queryDb(ctx.server, SOURCE_UID, 'deleteMany', {});
    await queryDb(ctx.server, TARGET_UID, 'deleteMany', {});
    await queryDb(ctx.server, LOCALIZED_UID, 'deleteMany', {});
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'mcp-cm-shaping',
      scaffold(app) {
        scaffoldComponent(app, {
          uid: HERO_UID,
          displayName: 'hero',
          attributes: {
            label: { type: 'string' },
            author: { type: 'relation', relation: 'oneToOne', target: TARGET_UID },
          },
        });
        scaffoldContentType(app, {
          singularName: 'mcp-shape-target',
          pluralName: 'mcp-shape-targets',
          displayName: 'mcp-shape-target',
          attributes: {
            name: { type: 'string' },
            secret: { type: 'string' },
          },
        });
        scaffoldContentType(app, {
          singularName: 'mcp-shape-source',
          pluralName: 'mcp-shape-sources',
          displayName: 'mcp-shape-source',
          attributes: {
            name: { type: 'string' },
            // Unidirectional to-one / to-many (the CTB "oneWay"/"manyWay" forms are stored like this)
            oneTarget: { type: 'relation', relation: 'oneToOne', target: TARGET_UID },
            manyTargets: { type: 'relation', relation: 'oneToMany', target: TARGET_UID },
            // morphToMany is the runtime relation kind `relations.isAnyToMany` ignores — the
            // output schema used to declare a single object here while the runtime returns an array.
            morphTargets: { type: 'relation', relation: 'morphToMany' },
            blocks: { type: 'dynamiczone', components: [HERO_UID] },
          },
        });
        scaffoldContentType(app, {
          singularName: 'mcp-shape-localized',
          pluralName: 'mcp-shape-localizeds',
          displayName: 'mcp-shape-localized',
          draftAndPublish: true,
          pluginOptions: { i18n: { localized: true } },
          attributes: {
            title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
          },
        });
        scaffoldConfig(app, 'features', { future: { adminTokens: true } });
        scaffoldConfig(app, 'server', { mcp: { enabled: true } });
        scaffoldConfig(app, 'admin', { secrets: { encryptionKey: 'test-encryption-key' } });
      },
    });

    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
    mcp = createMcpClient(ctx.server, 'strapi-mcp-shaping-test');

    // Created after boot on purpose: the registered locale input reads the locale codes once, at
    // bootstrap (see 'registered locale input comes from the localization provider').
    for (const locale of EXTRA_LOCALES) {
      const res = await rq.post('/i18n/locales', { body: { ...locale, isDefault: false } });
      expect(res.status).toBe(200);
    }
    // Default 60s hook timeout is too tight for this suite: 1 component + 3 content types
    // via the CTB API, a full Strapi boot, and 2 locale creations.
  }, 120000);

  afterAll(stopAllServers);

  afterEach(async () => {
    await deleteAllDocuments();
    await deleteAllAdminTokens();
  });

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  const createAdminToken = async (adminPermissions: AdminPermission[]): Promise<AdminToken> => {
    tokenCount += 1;
    const res = await rq.post('/admin/admin-tokens', {
      body: { name: `mcp-shaping-token-${tokenCount}`, adminPermissions },
    });
    expect(res.status).toBe(201);
    return res.body.data;
  };

  const getRegisteredTool = async (accessKey: string, name: string) => {
    const tools = (await mcp.listTools(accessKey)) as Array<{
      name: string;
      inputSchema?: JsonSchema;
      outputSchema?: JsonSchema;
    }>;
    const tool = tools.find((entry) => entry.name === name);
    expect(tool).toBeDefined();
    return tool!;
  };

  // Unwraps a (possibly nullable) JSON-Schema node to the object schema carrying `properties`.
  const resolveObjectSchema = (schema: JsonSchema | undefined): JsonSchema | undefined => {
    if (schema === undefined) return undefined;
    if (schema.properties !== undefined) return schema;
    if (Array.isArray(schema.anyOf)) {
      return schema.anyOf.find((candidate) => candidate.properties !== undefined);
    }
    return undefined;
  };

  const readPermission = (
    subject: string,
    // null → all fields permitted (admin "all fields" semantics)
    fields: string[] | null,
    locales?: string[],
    conditions: string[] = []
  ): AdminPermission => ({
    action: CM_READ_ACTION,
    subject,
    conditions,
    properties: { fields, ...(locales !== undefined ? { locales } : {}) },
  });

  const expectIdentityOnly = (entry: Record<string, unknown>) => {
    expect(typeof entry.documentId).toBe('string');
    for (const key of Object.keys(entry)) {
      expect(IDENTITY_KEYS).toContain(key);
    }
  };

  const expectSuccessfulToolCall = (response: JsonRpcResponse) => {
    // A cardinality mismatch between runtime shape and the registered output schema
    // surfaces here: the MCP SDK rejects the structuredContent before it is returned.
    expect(response.error).toBeUndefined();
    expect(response.result?.isError).not.toBe(true);
  };

  const seedSourceWithRelations = async () => {
    const target1 = await documents<Document>(ctx.server, TARGET_UID, 'create', {
      data: { name: 'Target 1', secret: 'SECRET-target-1' },
    });
    const target2 = await documents<Document>(ctx.server, TARGET_UID, 'create', {
      data: { name: 'Target 2', secret: 'SECRET-target-2' },
    });

    const source = await documents<Document>(ctx.server, SOURCE_UID, 'create', {
      data: {
        name: 'Source',
        oneTarget: target1.documentId,
        manyTargets: [target1.documentId, target2.documentId],
        morphTargets: {
          connect: [
            { documentId: target1.documentId, __type: TARGET_UID },
            { documentId: target2.documentId, __type: TARGET_UID },
          ],
        },
      },
    });

    return { source, target1, target2 };
  };

  // `fields: null` (all fields) keeps morph relations in scope: enumerated field
  // permissions never include morph attributes, which would drop them from both
  // getPermittedFields and the registered output schema.
  const createSourceReadToken = async () =>
    createAdminToken([readPermission(SOURCE_UID, null), readPermission(TARGET_UID, ['name'])]);

  // ---------------------------------------------------------------------------
  // Tests
  // ---------------------------------------------------------------------------

  test('get tool returns identity-only relations, with ARRAYS for to-many and morphToMany', async () => {
    const { source, target1, target2 } = await seedSourceWithRelations();

    const token = await createSourceReadToken();
    await mcp.initializeSession(token.accessKey);

    const response = await mcp.callTool(token.accessKey, 'get_mcp-shape-source', {
      documentId: source.documentId,
    });

    expectSuccessfulToolCall(response);

    const data = response.result?.structuredContent?.data as Record<string, unknown>;
    expect(data).toBeDefined();
    expect(data.name).toBe('Source');

    // to-one → single identity object
    expect(data.oneTarget).toEqual({ documentId: target1.documentId });

    // unidirectional oneToMany → identity array
    expect(Array.isArray(data.manyTargets)).toBe(true);
    const manyTargets = data.manyTargets as Array<Record<string, unknown>>;
    expect(manyTargets).toHaveLength(2);
    manyTargets.forEach(expectIdentityOnly);
    expect(manyTargets.map((entry) => entry.documentId).sort()).toEqual(
      [target1.documentId, target2.documentId].sort()
    );

    // morphToMany → identity array (regression for the isAnyToMany schema/runtime mismatch)
    expect(Array.isArray(data.morphTargets)).toBe(true);
    const morphTargets = data.morphTargets as Array<Record<string, unknown>>;
    expect(morphTargets).toHaveLength(2);
    morphTargets.forEach(expectIdentityOnly);

    // No target field leaks anywhere in the payload (regression for the original leak fix)
    const serialized = JSON.stringify(response.result?.structuredContent);
    expect(serialized).not.toContain('SECRET-');
    expect(serialized).not.toContain('Target 1');
  });

  test('registered output schema agrees with the runtime relation shapes', async () => {
    // The MCP TS SDK does not validate structuredContent server-side; strict clients
    // (MCP Inspector, Claude) validate against the outputSchema advertised in tools/list,
    // so a declared-vs-runtime cardinality mismatch breaks them. This pins the contract.
    const token = await createSourceReadToken();
    await mcp.initializeSession(token.accessKey);

    const tool = await getRegisteredTool(token.accessKey, 'get_mcp-shape-source');

    const dataSchema = resolveObjectSchema(tool.outputSchema?.properties?.data);
    expect(dataSchema).toBeDefined();

    // to-many → declared as an identity array (runtime returns an array — see get test)
    const manyTargetsSchema = dataSchema!.properties?.manyTargets;
    expect(manyTargetsSchema?.type).toBe('array');
    expect(resolveObjectSchema(manyTargetsSchema?.items)?.properties).toHaveProperty('documentId');

    // to-one → declared as a single (nullable) identity object
    expect(resolveObjectSchema(dataSchema!.properties?.oneTarget)?.properties).toHaveProperty(
      'documentId'
    );

    // Morph relations are dropped from the content-manager model DTO
    // (data-mapper formatAttributes ignores morphs), so the registered schema does not
    // declare them — they pass through the loose object unconstrained. The runtime still
    // returns identity arrays for them (see get test). If morphs ever land in the DTO,
    // the shape↔schema agreement unit tests (output-schemas.test.ts) guarantee the
    // declared schema becomes an array, not a single object.
    expect(dataSchema!.properties?.morphTargets).toBeUndefined();
  });

  test('registered locale input comes from the localization provider', async () => {
    const token = await createAdminToken([
      readPermission(LOCALIZED_UID, null, ['en']),
      readPermission(SOURCE_UID, null),
    ]);
    await mcp.initializeSession(token.accessKey);

    // Locale codes are read once at bootstrap: the extra locales created in beforeAll come
    // later, so the boot-time default locale is the only enum member.
    const localizedTool = await getRegisteredTool(token.accessKey, 'get_mcp-shape-localized');
    const localeSchema = localizedTool.inputSchema?.properties?.locale;
    expect(localeSchema?.enum).toEqual(['en']);
    expect(localeSchema?.default).toBe('en');
    expect(localeSchema?.description).toContain('Defaults to "en".');

    const sourceTool = await getRegisteredTool(token.accessKey, 'get_mcp-shape-source');
    const sourceLocaleSchema = sourceTool.inputSchema?.properties?.locale;
    expect(sourceLocaleSchema?.type).toBe('string');
    expect(sourceLocaleSchema?.enum).toBeUndefined();
    expect(sourceLocaleSchema?.description).toBe(
      'This content type is not localized. Locale is ignored.'
    );
  });

  test('list tool returns identity-only relation arrays in results', async () => {
    const { source } = await seedSourceWithRelations();

    const token = await createSourceReadToken();
    await mcp.initializeSession(token.accessKey);

    const response = await mcp.callTool(token.accessKey, 'list_mcp-shape-source', {});

    expectSuccessfulToolCall(response);

    const results = response.result?.structuredContent?.results as Array<Record<string, unknown>>;
    expect(results).toHaveLength(1);
    expect(results[0].documentId).toBe(source.documentId);

    expect(Array.isArray(results[0].manyTargets)).toBe(true);
    (results[0].manyTargets as Array<Record<string, unknown>>).forEach(expectIdentityOnly);

    expect(JSON.stringify(response.result?.structuredContent)).not.toContain('SECRET-');
  });

  test('localizations carry the status computed BEFORE shaping strips timestamps', async () => {
    const localized = (method: 'create' | 'update' | 'publish', params: Record<string, unknown>) =>
      documents<Document>(ctx.server, LOCALIZED_UID, method, params);

    // en: draft only → top-level status 'draft'
    const document = await localized('create', { data: { title: 'EN draft' }, locale: 'en' });

    // fr: published, then the draft is modified afterwards → status 'modified'
    await localized('update', {
      documentId: document.documentId,
      locale: 'fr',
      data: { title: 'FR v1' },
    });
    await localized('publish', { documentId: document.documentId, locale: 'fr' });
    // Status 'modified' relies on draft.updatedAt > published.updatedAt — make the gap unambiguous.
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    await localized('update', {
      documentId: document.documentId,
      locale: 'fr',
      data: { title: 'FR v2' },
    });

    // it: published and untouched since → status 'published'
    await localized('update', {
      documentId: document.documentId,
      locale: 'it',
      data: { title: 'IT v1' },
    });
    await localized('publish', { documentId: document.documentId, locale: 'it' });

    const token = await createAdminToken([
      readPermission(LOCALIZED_UID, ['title'], ['en', 'fr', 'it']),
    ]);
    await mcp.initializeSession(token.accessKey);

    const response = await mcp.callTool(token.accessKey, 'get_mcp-shape-localized', {
      documentId: document.documentId,
      locale: 'en',
    });

    expectSuccessfulToolCall(response);

    const data = response.result?.structuredContent?.data as Record<string, unknown>;
    expect(data).toBeDefined();
    expect(data.status).toBe('draft');

    const localizations = data.localizations as Array<Record<string, unknown>>;
    expect(Array.isArray(localizations)).toBe(true);
    expect(localizations).toHaveLength(2);
    localizations.forEach(expectIdentityOnly);

    // Identity-only shape WITH the freshly-computed status (admin parity)
    expect(localizations).toEqual(
      expect.arrayContaining([
        { documentId: document.documentId, locale: 'fr', status: 'modified' },
        { documentId: document.documentId, locale: 'it', status: 'published' },
      ])
    );
  });

  // ---------------------------------------------------------------------------
  // Explicit `populate` propagation (regression: populateFromQuery ignored the
  // caller's `populate` and reduced it to {} before it ever reached the Document Service)
  // ---------------------------------------------------------------------------

  describe('explicit populate propagation', () => {
    test('get tool inlines a relation named via an array populate spec', async () => {
      const { source, target1 } = await seedSourceWithRelations();

      const token = await createSourceReadToken();
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, 'get_mcp-shape-source', {
        documentId: source.documentId,
        populate: ['oneTarget'],
      });

      expectSuccessfulToolCall(response);
      const data = response.result?.structuredContent?.data as Record<string, unknown>;
      // Previously: populate reached the Document Service as `{}`, so oneTarget stayed an
      // identity-only stub ({ documentId }) even though inlining was requested.
      expect(data.oneTarget).toMatchObject({ documentId: target1.documentId, name: 'Target 1' });
      // The token's TARGET_UID permission is restricted to ['name'] — secret must not leak.
      expect(data.oneTarget).not.toHaveProperty('secret');
    });

    test('get tool inlines relations when populate is the "*" wildcard', async () => {
      const { source, target1 } = await seedSourceWithRelations();

      const token = await createSourceReadToken();
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, 'get_mcp-shape-source', {
        documentId: source.documentId,
        populate: '*',
      });

      expectSuccessfulToolCall(response);
      const data = response.result?.structuredContent?.data as Record<string, unknown>;
      expect(data.oneTarget).toMatchObject({ documentId: target1.documentId, name: 'Target 1' });
    });

    test('get tool honors a nested populate spec with per-relation fields', async () => {
      const { source, target1 } = await seedSourceWithRelations();

      const token = await createSourceReadToken();
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, 'get_mcp-shape-source', {
        documentId: source.documentId,
        populate: { oneTarget: { fields: ['name'] } },
      });

      expectSuccessfulToolCall(response);
      const data = response.result?.structuredContent?.data as Record<string, unknown>;
      expect(data.oneTarget).toMatchObject({ documentId: target1.documentId, name: 'Target 1' });
    });

    test('list tool inlines a relation named via an array populate spec', async () => {
      const { source, target1 } = await seedSourceWithRelations();

      const token = await createSourceReadToken();
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, 'list_mcp-shape-source', {
        populate: ['oneTarget'],
      });

      expectSuccessfulToolCall(response);
      const results = response.result?.structuredContent?.results as Array<Record<string, unknown>>;
      const found = results.find((entry) => entry.documentId === source.documentId);
      expect(found?.oneTarget).toMatchObject({ documentId: target1.documentId, name: 'Target 1' });
    });

    test('get tool still returns identity-only stubs when populate is omitted (default unchanged)', async () => {
      const { source, target1 } = await seedSourceWithRelations();

      const token = await createSourceReadToken();
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, 'get_mcp-shape-source', {
        documentId: source.documentId,
      });

      expectSuccessfulToolCall(response);
      const data = response.result?.structuredContent?.data as Record<string, unknown>;
      expect(data.oneTarget).toEqual({ documentId: target1.documentId });
    });

    test('get tool falls back to an identity stub when the token has NO permission on the target type', async () => {
      const { source, target1 } = await seedSourceWithRelations();

      // Read is granted on the SOURCE type only — zero permission of any kind on TARGET_UID,
      // as opposed to the field-restricted (['name']) token used elsewhere in this block.
      const token = await createAdminToken([readPermission(SOURCE_UID, null)]);
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, 'get_mcp-shape-source', {
        documentId: source.documentId,
        populate: ['oneTarget'],
      });

      // Inlining is opt-in via `populate`, but createInlineRelationResolver's type-level
      // `cannot.read()` check on the target type still gates it — no permission at all on
      // TARGET_UID must degrade to the identity-only stub, not an error and not a partial leak.
      expectSuccessfulToolCall(response);
      const data = response.result?.structuredContent?.data as Record<string, unknown>;
      expect(data.oneTarget).toEqual({ documentId: target1.documentId });

      const serialized = JSON.stringify(response.result?.structuredContent);
      expect(serialized).not.toContain('Target 1');
      expect(serialized).not.toContain('SECRET-');
    });
  });

  // ---------------------------------------------------------------------------
  // Nested relation filters — scope-cut regression (relation-target field exposure)
  // ---------------------------------------------------------------------------

  describe('nested relation filters are rejected (scope cut)', () => {
    test('filtering on a related entry field is rejected by input validation', async () => {
      await seedSourceWithRelations();

      const token = await createSourceReadToken();
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, 'list_mcp-shape-source', {
        filters: { oneTarget: { secret: { $eq: 'SECRET-target-1' } } },
      });

      // Previously: the schema accepted this and returned the matching source, exposing
      // the target's `secret` value through result membership even though the token's
      // TARGET_UID permission never granted read access to `secret`.
      expect(response.result?.isError).toBe(true);
    });

    test('filtering on a top-level scalar field still works', async () => {
      const { source } = await seedSourceWithRelations();

      const token = await createSourceReadToken();
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, 'list_mcp-shape-source', {
        filters: { name: { $eq: 'Source' } },
      });

      expectSuccessfulToolCall(response);
      const results = response.result?.structuredContent?.results as Array<Record<string, unknown>>;
      expect(results.map((entry) => entry.documentId)).toContain(source.documentId);
    });
  });

  // ---------------------------------------------------------------------------
  // Dynamic-zone / morph "on" fragments — regression for the inline-path matcher
  // ---------------------------------------------------------------------------

  describe('dynamic-zone "on" fragment inlining', () => {
    const seedSourceWithDynamicZoneBlock = async () => {
      const target = await documents<Document>(ctx.server, TARGET_UID, 'create', {
        data: { name: 'Block Author', secret: 'SECRET-block-author' },
      });

      const source = await documents<Document>(ctx.server, SOURCE_UID, 'create', {
        data: {
          name: 'Source with block',
          blocks: [{ __component: HERO_UID, label: 'Hero label', author: target.documentId }],
        },
      });

      return { source, target };
    };

    test('get tool inlines a relation nested under a dynamic-zone "on" fragment', async () => {
      const { source, target } = await seedSourceWithDynamicZoneBlock();

      const token = await createSourceReadToken();
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, 'get_mcp-shape-source', {
        documentId: source.documentId,
        populate: { blocks: { on: { [HERO_UID]: { populate: ['author'] } } } },
      });

      expectSuccessfulToolCall(response);
      const data = response.result?.structuredContent?.data as Record<string, unknown>;
      const blocks = data.blocks as Array<Record<string, unknown>>;
      expect(blocks).toHaveLength(1);
      // Previously: the inline-path matcher only followed a direct `populate` key, never
      // descending into `on` fragments, so `author` stayed an identity-only stub here.
      expect(blocks[0].author).toMatchObject({
        documentId: target.documentId,
        name: 'Block Author',
      });
      expect(blocks[0].author).not.toHaveProperty('secret');
    });

    test('get tool never fetches the dynamic-zone relation when only "blocks" is populated', async () => {
      const { source } = await seedSourceWithDynamicZoneBlock();

      const token = await createSourceReadToken();
      await mcp.initializeSession(token.accessKey);

      // `populate: ['blocks']` populates the dynamic zone container itself, but does not
      // reach into a component's own relations — a dynamic zone only accepts nested
      // populate wrapped in `on` (disambiguating by component type), which is exactly
      // what the "on fragment" test above exercises. Without it, the Document Service
      // never fetches `author` at all, so it is absent, not merely an un-inlined stub.
      const response = await mcp.callTool(token.accessKey, 'get_mcp-shape-source', {
        documentId: source.documentId,
        populate: ['blocks'],
      });

      expectSuccessfulToolCall(response);
      const data = response.result?.structuredContent?.data as Record<string, unknown>;
      const blocks = data.blocks as Array<Record<string, unknown>>;
      expect(blocks).toHaveLength(1);
      expect(blocks[0]).not.toHaveProperty('author');
    });
  });

  // ---------------------------------------------------------------------------
  // Explicit populate / fields vs. permission conditions and status
  // ---------------------------------------------------------------------------

  describe('explicit populate and fields keep the permission check and status intact', () => {
    const IS_CREATOR = 'admin::is-creator';

    const getAdminId = async () => {
      const res = await rq.get('/admin/users/me');
      expect(res.status).toBe(200);
      return res.body.data.id as number;
    };

    const setCreator = (documentId: string, adminId: number) =>
      queryDb(ctx.server, SOURCE_UID, 'update', {
        where: { documentId },
        data: { createdBy: adminId },
      });

    test('get tool lets an is-creator grant read its own document with an explicit populate', async () => {
      const { source, target1 } = await seedSourceWithRelations();
      await setCreator(source.documentId, await getAdminId());

      const token = await createAdminToken([
        readPermission(SOURCE_UID, null, undefined, [IS_CREATOR]),
        readPermission(TARGET_UID, ['name']),
      ]);
      await mcp.initializeSession(token.accessKey);

      // Previously: explicit populate skipped the populate-builder, so `createdBy` was not
      // loaded and the is-creator condition denied the creator its own document.
      for (const args of [
        { populate: ['oneTarget'] },
        { populate: ['oneTarget'], fields: ['name'] },
        { populate: { oneTarget: { fields: ['name'] } } },
      ]) {
        const response = await mcp.callTool(token.accessKey, 'get_mcp-shape-source', {
          documentId: source.documentId,
          ...args,
        });

        expectSuccessfulToolCall(response);
        const data = response.result?.structuredContent?.data as Record<string, unknown>;
        expect(data.oneTarget).toMatchObject({ documentId: target1.documentId, name: 'Target 1' });
        // createdBy was loaded for the check only: the response matches the request.
        expect(data).not.toHaveProperty('createdBy');
      }
    });

    test('get tool still denies an is-creator grant a document it did not create', async () => {
      // Created without a creator: the is-creator condition cannot match.
      const { source } = await seedSourceWithRelations();

      const token = await createAdminToken([
        readPermission(SOURCE_UID, null, undefined, [IS_CREATOR]),
        readPermission(TARGET_UID, ['name']),
      ]);
      await mcp.initializeSession(token.accessKey);

      const response = await mcp.callTool(token.accessKey, 'get_mcp-shape-source', {
        documentId: source.documentId,
        populate: ['oneTarget'],
      });

      expect(response.result?.isError).toBe(true);
      expect(JSON.stringify(response.result)).not.toContain('Target 1');
    });

    test('fields keeps the computed status of a published, then edited document', async () => {
      const localized = (
        method: 'create' | 'update' | 'publish',
        params: Record<string, unknown>
      ) => documents<Document>(ctx.server, LOCALIZED_UID, method, params);

      const document = await localized('create', { data: { title: 'v1' }, locale: 'en' });
      await localized('publish', { documentId: document.documentId, locale: 'en' });
      // Status 'modified' relies on draft.updatedAt > published.updatedAt — make the gap unambiguous.
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
      await localized('update', {
        documentId: document.documentId,
        locale: 'en',
        data: { title: 'v2' },
      });

      const token = await createAdminToken([readPermission(LOCALIZED_UID, ['title'], ['en'])]);
      await mcp.initializeSession(token.accessKey);

      // Previously: `fields: ['title']` dropped publishedAt/updatedAt from the fetched rows, so
      // the status computation treated the document as a draft.
      const listResponse = await mcp.callTool(token.accessKey, 'list_mcp-shape-localized', {
        locale: 'en',
        fields: ['title'],
      });
      expectSuccessfulToolCall(listResponse);
      const results = listResponse.result?.structuredContent?.results as Array<
        Record<string, unknown>
      >;
      const listed = results.find((entry) => entry.documentId === document.documentId);
      expect(listed).toMatchObject({ title: 'v2', status: 'modified' });
      // Fetched for the status only: not part of the requested projection.
      expect(listed).not.toHaveProperty('publishedAt');
      expect(listed).not.toHaveProperty('updatedAt');

      const getResponse = await mcp.callTool(token.accessKey, 'get_mcp-shape-localized', {
        documentId: document.documentId,
        locale: 'en',
        fields: ['title'],
      });
      expectSuccessfulToolCall(getResponse);
      const structured = getResponse.result?.structuredContent as
        | {
            data: Record<string, unknown>;
            meta: { availableStatus: Array<Record<string, unknown>> };
          }
        | undefined;
      expect(structured).toBeDefined();
      const { data, meta } = structured!;
      expect(data).toMatchObject({ title: 'v2', status: 'modified' });
      expect(data).not.toHaveProperty('publishedAt');
      expect(data).not.toHaveProperty('updatedAt');
      // The other version is the published row, not a second draft.
      expect(meta.availableStatus[0].publishedAt).not.toBeNull();
    });

    test('nested populate filters and sort are rejected for a field the role cannot read', async () => {
      const { source } = await seedSourceWithRelations();

      // The role can read the target's `name`, but not its `secret`.
      const token = await createSourceReadToken();
      await mcp.initializeSession(token.accessKey);

      // Previously: nested filters/sort were checked against the SOURCE type's fields, so
      // they could probe the target's `secret` through result membership or order.
      for (const populate of [
        { oneTarget: { filters: { secret: { $eq: 'SECRET-target-1' } } } },
        { manyTargets: { sort: ['secret:asc'] } },
        // Deeper: a dynamic-zone fragment's relation to the same target type.
        {
          blocks: {
            on: { [HERO_UID]: { populate: { author: { filters: { secret: { $null: false } } } } } },
          },
        },
      ]) {
        const response = await mcp.callTool(token.accessKey, 'get_mcp-shape-source', {
          documentId: source.documentId,
          populate,
        });

        expect(response.result?.isError).toBe(true);
        expect(JSON.stringify(response.result)).not.toContain('SECRET-');
      }
    });
  });
});
