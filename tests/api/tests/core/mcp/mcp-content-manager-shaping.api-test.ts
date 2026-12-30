import type { UID } from '@strapi/types';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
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
 *  - create and update replies carry the relations the write stored, like `get_*`;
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

const CM_READ_ACTION = 'plugin::content-manager.explorer.read';
const CM_CREATE_ACTION = 'plugin::content-manager.explorer.create';
const CM_UPDATE_ACTION = 'plugin::content-manager.explorer.update';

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
  });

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
    locales?: string[]
  ): AdminPermission => ({
    action: CM_READ_ACTION,
    subject,
    conditions: [],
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

  test('create and update replies list the to-many relations they stored', async () => {
    const targets = [];
    for (const name of ['Target 1', 'Target 2']) {
      targets.push(await documents<Document>(ctx.server, TARGET_UID, 'create', { data: { name } }));
    }
    const [target1, target2] = targets;

    const token = await createAdminToken([
      readPermission(SOURCE_UID, null),
      readPermission(TARGET_UID, ['name']),
      { ...readPermission(SOURCE_UID, null), action: CM_CREATE_ACTION },
      { ...readPermission(SOURCE_UID, null), action: CM_UPDATE_ACTION },
    ]);
    await mcp.initializeSession(token.accessKey);

    const created = await mcp.callTool(token.accessKey, 'create_mcp-shape-source', {
      data: { name: 'Source', manyTargets: { connect: [target1.documentId] } },
    });
    expectSuccessfulToolCall(created);
    const createdData = created.result?.structuredContent?.data as Record<string, unknown>;
    expect(createdData.manyTargets).toEqual([{ documentId: target1.documentId }]);

    const updated = await mcp.callTool(token.accessKey, 'update_mcp-shape-source', {
      documentId: createdData.documentId,
      data: { manyTargets: { connect: [target2.documentId] } },
    });
    expectSuccessfulToolCall(updated);
    expect(updated.result?.structuredContent?.data).toMatchObject({
      manyTargets: [{ documentId: target1.documentId }, { documentId: target2.documentId }],
    });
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
});
