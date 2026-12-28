import type { Data, UID } from '@strapi/types';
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
  expectExecutionError,
  expectInputValidationError,
  expectToolOk,
  type AdminPermission,
  type AdminToken,
  type AdvertisedTool,
} from './utils/mcp-client';

/**
 * JSON-RPC coverage for the Content Manager MCP *write* contracts.
 *
 * The Zod projection itself is unit-tested in
 * `packages/core/content-manager/server/src/mcp/__tests__/data-schema-*.test.ts`, which
 * `safeParse`s the schemas directly. Those tests cannot show that the advertised schema and
 * the server agree: the MCP SDK validates input *before* the handler runs, so a schema that
 * is too strict rejects a write the server would accept, and one that is too lenient defers
 * to a late entity-validator failure. Both only surface over a real `tools/call`.
 *
 * What this file pins, end to end through `POST /mcp`:
 *  - a D&P create accepts a draft that omits a required scalar and a required single
 *    component, and the row persists; an explicit `null` is accepted on create and clears
 *    them on an update;
 *  - a non-D&P create keeps the hard gate, and an id-less component on a non-D&P update is
 *    validated as a create, with the failing field named in the error;
 *  - a component `{ id }` patch keeps the fields it omits, on a component and on a
 *    dynamic-zone entry; dynamic-zone entries are untyped in the schema, so the server rejects
 *    an unknown component, and on a non-D&P update an id-less entry missing a required field;
 *  - an update that creates a locale refuses component ids (they would blank the shared
 *    component on every locale), requires the D&P required aggregates, at the top level and
 *    inside a component it sends, and copies the shared component from the existing locale;
 *  - on a localized model without D&P, that update copies a shared required field, so only the
 *    localized ones are required, and only those are named;
 *  - a dynamic zone read with `get_*`, to-many relations included, can be written back as is;
 *  - the first `write_*` of a D&P single type requires its required dynamic zone and refuses
 *    component ids;
 *  - `tools/list` names those late checks in the per-token `data` description, never a field
 *    the token cannot write or a private one, and the tool descriptions name no field.
 */

const DP_UID: UID.CollectionType = 'api::mcp-write-dp.mcp-write-dp';
const NO_DP_UID: UID.CollectionType = 'api::mcp-write-nodp.mcp-write-nodp';
const SINGLE_UID: UID.SingleType = 'api::mcp-write-single.mcp-write-single';
const I18N_UID: UID.CollectionType = 'api::mcp-write-i18n.mcp-write-i18n';

// `slugifyUidForMcpToolName` collapses `api::x.x` to a single `x`.
const DP_SLUG = 'mcp-write-dp';
const NO_DP_SLUG = 'mcp-write-nodp';
const SINGLE_SLUG = 'mcp-write-single';
const I18N_SLUG = 'mcp-write-i18n';

const LOCALES = ['en', 'fr'];

const CM_ACTIONS = {
  create: 'plugin::content-manager.explorer.create',
  read: 'plugin::content-manager.explorer.read',
  update: 'plugin::content-manager.explorer.update',
};

const localized = { i18n: { localized: true } };
const shared = { i18n: { localized: false } };

/** Required leaf inside a component: the id-less-create rejection hinges on it. */
const SEO_COMPONENT = 'mcpwrite.seo';
/** Dynamic-zone components: `hero` has a required leaf, `cta` does not. */
const HERO_COMPONENT = 'mcpwrite.hero';
const CTA_COMPONENT = 'mcpwrite.cta';
/** A component holding a required repeatable component, which every create requires. */
const PROMO_COMPONENT = 'mcpwrite.promo';
/** A dynamic-zone component with a to-many relation, which `get_*` returns as an array. */
const RELATED_COMPONENT = 'mcpwrite.related';
/** A component holding a private required list: no tool may name it or offer it. */
const GUARDED_COMPONENT = 'mcpwrite.guarded';

const DP_FIELDS = [
  'title',
  'subtitle',
  'seo',
  'items',
  'sections',
  'promo',
  'sharedRows',
  'guarded',
];
const NO_DP_FIELDS = ['title', 'seo', 'sections'];
const SINGLE_FIELDS = ['headline', 'seo', 'blocks'];
const I18N_FIELDS = ['name', 'code'];

type SeoRow = { id: Data.ID; label: string | null; note: string | null };
type SectionRow = { id: Data.ID; __component: string; title?: string | null; text?: string };

type DpDocument = {
  documentId: Data.DocumentID;
  locale: string;
  title: string | null;
  subtitle: string | null;
  publishedAt: string | null;
  seo: SeoRow | null;
  items: Array<{ id: Data.ID; text: string | null }>;
  sections: SectionRow[];
  promo: { id: Data.ID; label: string | null } | null;
};

/**
 * On a localized subject the permission must also carry `locales`; without it the permission
 * checker denies every locale and the tool returns "Forbidden access".
 */
const fieldPermission = (
  action: string,
  subject: string,
  fields: string[],
  locales?: string[]
): AdminPermission => ({
  action,
  subject,
  conditions: [],
  properties: locales === undefined ? { fields } : { fields, locales },
});

describe('MCP content-manager write contracts (api)', () => {
  let ctx: TestApp;
  let rq: Client;
  let mcp: ReturnType<typeof createMcpClient>;
  let token: AdminToken;

  const findDp = (documentId: Data.DocumentID, locale: string) =>
    documents<DpDocument | null>(ctx.server, DP_UID, 'findOne', {
      documentId,
      locale,
      populate: ['seo', 'items', 'sections', 'promo'],
    });

  /** The `data` field description, which `update_*` / `write_*` build per token. */
  const dataDescriptionOf = (tool: AdvertisedTool): string =>
    ((tool.inputSchema?.properties as Record<string, { description?: string }> | undefined)?.data
      ?.description ?? '') as string;

  const findTool = (
    tools: AdvertisedTool[],
    name: string
  ): AdvertisedTool & { description: string } => {
    const tool = tools.find((candidate) => candidate.name === name);
    expect(tool).toBeDefined();
    return tool as AdvertisedTool & { description: string };
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'mcp-cm-write-contracts',
      scaffold(app) {
        scaffoldComponent(app, {
          uid: SEO_COMPONENT,
          attributes: {
            label: { type: 'string', required: true },
            note: { type: 'string' },
          },
        });
        scaffoldComponent(app, {
          uid: HERO_COMPONENT,
          attributes: {
            title: { type: 'string', required: true },
            subtitle: { type: 'string' },
          },
        });
        scaffoldComponent(app, {
          uid: CTA_COMPONENT,
          attributes: { text: { type: 'string' } },
        });
        scaffoldComponent(app, {
          uid: PROMO_COMPONENT,
          attributes: {
            label: { type: 'string' },
            links: {
              type: 'component',
              component: CTA_COMPONENT,
              repeatable: true,
              required: true,
            },
          },
        });
        scaffoldComponent(app, {
          uid: GUARDED_COMPONENT,
          attributes: {
            label: { type: 'string' },
            secretLinks: {
              type: 'component',
              component: CTA_COMPONENT,
              repeatable: true,
              required: true,
              private: true,
            },
          },
        });
        scaffoldComponent(app, {
          uid: RELATED_COMPONENT,
          attributes: {
            targets: { type: 'relation', relation: 'oneToMany', target: NO_DP_UID },
            // `get_*` returns an admin::user relation as the user object, with no documentId.
            reviewers: { type: 'relation', relation: 'oneToMany', target: 'admin::user' },
          },
        });

        // Draft & publish and localized: create resolves to a draft (required scalars and
        // single components relaxed), `seo` is shared across locales, and `items` is a
        // required aggregate, which drafts do not relax.
        scaffoldContentType(app, {
          singularName: 'mcp-write-dp',
          pluralName: 'mcp-write-dps',
          displayName: 'mcp-write-dp',
          draftAndPublish: true,
          pluginOptions: localized,
          attributes: {
            title: { type: 'string', required: true, pluginOptions: localized },
            subtitle: { type: 'string', pluginOptions: localized },
            seo: {
              type: 'component',
              component: SEO_COMPONENT,
              repeatable: false,
              required: true,
              pluginOptions: shared,
            },
            items: {
              type: 'component',
              component: CTA_COMPONENT,
              repeatable: true,
              required: true,
              pluginOptions: localized,
            },
            sections: {
              type: 'dynamiczone',
              components: [HERO_COMPONENT, CTA_COMPONENT],
              pluginOptions: localized,
            },
            promo: {
              type: 'component',
              component: PROMO_COMPONENT,
              repeatable: false,
              pluginOptions: localized,
            },
            // Shared list whose entries hold a required list: a new locale fills the key from
            // an existing locale, but entries sent non-empty are kept and checked as a creation.
            sharedRows: {
              type: 'component',
              component: PROMO_COMPONENT,
              repeatable: true,
              pluginOptions: shared,
            },
            // Never sent by the tests: only here so `tools/list` can show it names no private field.
            guarded: {
              type: 'component',
              component: GUARDED_COMPONENT,
              repeatable: false,
              pluginOptions: localized,
            },
          },
        });

        // No draft & publish: writes are published, so required fields stay hard-gated on
        // create and an id-less component on update is validated as a creation.
        scaffoldContentType(app, {
          singularName: 'mcp-write-nodp',
          pluralName: 'mcp-write-nodps',
          displayName: 'mcp-write-nodp',
          draftAndPublish: false,
          attributes: {
            title: { type: 'string', required: true },
            seo: { type: 'component', component: SEO_COMPONENT, repeatable: false },
            sections: { type: 'dynamiczone', components: [HERO_COMPONENT, CTA_COMPONENT] },
          },
        });

        // Localized without draft & publish: a new locale is published, but its shared `code`
        // is filled from an existing locale before the entity validator runs.
        scaffoldContentType(app, {
          singularName: 'mcp-write-i18n',
          pluralName: 'mcp-write-i18ns',
          displayName: 'mcp-write-i18n',
          draftAndPublish: false,
          pluginOptions: localized,
          attributes: {
            name: { type: 'string', required: true, pluginOptions: localized },
            code: { type: 'string', required: true, pluginOptions: shared },
          },
        });

        // A D&P localized single type with a required dynamic zone: its first `write_*`
        // creates the document, and the entity validator requires `blocks` on that create.
        scaffoldContentType(app, {
          kind: 'singleType',
          singularName: 'mcp-write-single',
          pluralName: 'mcp-write-singles',
          displayName: 'mcp-write-single',
          draftAndPublish: true,
          pluginOptions: localized,
          attributes: {
            headline: { type: 'string', pluginOptions: localized },
            seo: {
              type: 'component',
              component: SEO_COMPONENT,
              repeatable: false,
              pluginOptions: localized,
            },
            blocks: {
              type: 'dynamiczone',
              components: [CTA_COMPONENT, RELATED_COMPONENT],
              required: true,
              pluginOptions: localized,
            },
          },
        });

        scaffoldConfig(app, 'features', { future: { adminTokens: true } });
        scaffoldConfig(app, 'server', { mcp: { enabled: true } });
        scaffoldConfig(app, 'admin', { secrets: { encryptionKey: 'test-encryption-key' } });
      },
      seed: {
        adminUsers: [SUPER_ADMIN],
        locales: [{ code: 'fr', name: 'French (fr)' }],
      },
    });

    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
    mcp = createMcpClient(ctx.server, 'strapi-mcp-write-contracts');

    // One token permitted on every field of the three models, in both locales.
    const adminPermissions = [CM_ACTIONS.create, CM_ACTIONS.update, CM_ACTIONS.read].flatMap(
      (action) => [
        fieldPermission(action, DP_UID, DP_FIELDS, LOCALES),
        fieldPermission(action, NO_DP_UID, NO_DP_FIELDS),
        fieldPermission(action, SINGLE_UID, SINGLE_FIELDS, LOCALES),
        fieldPermission(action, I18N_UID, I18N_FIELDS, LOCALES),
      ]
    );
    const res = await rq.post('/admin/admin-tokens', {
      body: { name: 'mcp-write-contracts-token', adminPermissions },
    });
    expect(res.status).toBe(201);
    token = res.body.data;
    await mcp.initializeSession(token.accessKey);
  });

  afterAll(stopAllServers);

  afterEach(async () => {
    await queryDb(ctx.server, DP_UID, 'deleteMany', {});
    await queryDb(ctx.server, NO_DP_UID, 'deleteMany', {});
    await queryDb(ctx.server, SINGLE_UID, 'deleteMany', {});
    await queryDb(ctx.server, I18N_UID, 'deleteMany', {});
  });

  const call = (name: string, args: Record<string, unknown>) =>
    mcp.callTool(token.accessKey, name, args);

  /** An English D&P draft with a shared `seo`, as the starting point of the locale tests. */
  const createEnglishDraft = async () => {
    const created = await documents<DpDocument>(ctx.server, DP_UID, 'create', {
      locale: 'en',
      data: {
        title: 'English',
        seo: { label: 'shared-label', note: 'shared-note' },
        items: [{ text: 'first' }],
        sections: [{ __component: HERO_COMPONENT, title: 'Hero', subtitle: 'sub' }],
      },
      populate: ['seo', 'items', 'sections'],
    });
    return created;
  };

  describe('create', () => {
    test('D&P create accepts a draft omitting a required scalar and a required component, and persists it', async () => {
      // Neither `title` (required scalar) nor `seo` (required single component) is supplied.
      // The admin panel saves this draft, so MCP must too. `items` is a required aggregate,
      // which the entity validator requires on every create, so it is sent empty.
      expectToolOk(
        await call(`create_${DP_SLUG}`, { data: { subtitle: 'draft in progress', items: [] } })
      );

      const rows = await queryDb<DpDocument[]>(ctx.server, DP_UID, 'findMany', {
        populate: ['seo'],
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        subtitle: 'draft in progress',
        title: null,
        seo: null,
        publishedAt: null,
      });
    });

    test('D&P create accepts an explicit null on a draft-required scalar and component', async () => {
      // `.optional()` alone would reject these inside the SDK, before the handler runs:
      // omission and `null` are different writes, and only `null` clears a field.
      expectToolOk(
        await call(`create_${DP_SLUG}`, {
          data: { title: null, seo: null, subtitle: 'cleared', items: [] },
        })
      );

      const rows = await queryDb<DpDocument[]>(ctx.server, DP_UID, 'findMany', {
        populate: ['seo'],
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ title: null, seo: null });
    });

    test('D&P create still requires a required repeatable component', async () => {
      // Drafts do not relax required aggregates, so the advertised create schema keeps the key.
      expectInputValidationError(
        await call(`create_${DP_SLUG}`, { data: { subtitle: 'no items' } }),
        'items'
      );
      await expect(queryDb(ctx.server, DP_UID, 'count', {})).resolves.toBe(0);
    });

    test('non-D&P create rejects an omitted required scalar at the Zod boundary', async () => {
      // The write is published immediately, so the hard gate is kept and the agent gets the
      // earlier, clearer error rather than a late entity-validator failure.
      expectInputValidationError(await call(`create_${NO_DP_SLUG}`, { data: {} }), 'title');
      await expect(queryDb(ctx.server, NO_DP_UID, 'count', {})).resolves.toBe(0);
    });

    test('a dynamic-zone entry of an unknown component is rejected by the server', async () => {
      // Dynamic-zone entries are untyped in the schema, so the entity validator rejects it.
      expectExecutionError(
        await call(`create_${DP_SLUG}`, {
          data: { items: [], sections: [{ __component: 'mcpwrite.nope' }] },
        }),
        `create_${DP_SLUG}`,
        /errors occurred|__component/
      );
      await expect(queryDb(ctx.server, DP_UID, 'count', {})).resolves.toBe(0);
    });
  });

  describe('update of an existing version', () => {
    test('update accepts empty data on both model kinds', async () => {
      const dpDoc = await documents<DpDocument>(ctx.server, DP_UID, 'create', {
        data: { title: 'dp', items: [] },
      });
      const noDpDoc = await documents<DpDocument>(ctx.server, NO_DP_UID, 'create', {
        data: { title: 'nodp' },
      });

      // Updates are partial on both kinds: omission preserves the current value.
      expectToolOk(await call(`update_${DP_SLUG}`, { documentId: dpDoc.documentId, data: {} }));
      expectToolOk(
        await call(`update_${NO_DP_SLUG}`, { documentId: noDpDoc.documentId, data: {} })
      );
    });

    test('non-D&P update rejects an id-less component that omits its required leaf, naming it', async () => {
      const seeded = await documents<DpDocument>(ctx.server, NO_DP_UID, 'create', {
        data: { title: 'seeded', seo: { label: 'original' } },
      });

      // An id-less component on update is a *create* server-side (the Document Service
      // deletes the old row and inserts a fresh one), so it is validated as a create, and the
      // error must name the missing field rather than say `Invalid input`.
      const text = expectInputValidationError(
        await call(`update_${NO_DP_SLUG}`, {
          documentId: seeded.documentId,
          data: { seo: { note: 'replacement without its required label' } },
        })
      );
      expect(text).toContain('data.seo: component without "id"');
      expect(text).toContain('label:');

      const rows = await queryDb<Array<{ seo: SeoRow }>>(ctx.server, NO_DP_UID, 'findMany', {
        populate: ['seo'],
      });
      expect(rows).toHaveLength(1);
      expect(rows[0].seo.label).toBe('original');
    });

    test('non-D&P update: the server validates an id-less dynamic-zone entry as a create', async () => {
      const seeded = await documents<{
        documentId: Data.DocumentID;
        sections: SectionRow[];
      }>(ctx.server, NO_DP_UID, 'create', {
        data: { title: 'seeded', sections: [{ __component: HERO_COMPONENT, title: 'Hero' }] },
        populate: ['sections'],
      });
      const readSections = async () =>
        (
          await documents<{ sections: SectionRow[] }>(ctx.server, NO_DP_UID, 'findOne', {
            documentId: seeded.documentId,
            populate: ['sections'],
          })
        ).sections;

      // The entry has no id, so the server creates a new row and checks it as a creation:
      // the required `title` is missing. Entries are untyped in the schema, so this is the
      // entity validator's rejection, and nothing is written.
      expectExecutionError(
        await call(`update_${NO_DP_SLUG}`, {
          documentId: seeded.documentId,
          data: { sections: [{ __component: HERO_COMPONENT, subtitle: 'no title' }] },
        }),
        `update_${NO_DP_SLUG}`,
        'title must be defined'
      );
      await expect(readSections()).resolves.toEqual([
        expect.objectContaining({ id: seeded.sections[0].id, title: 'Hero', subtitle: null }),
      ]);

      // An unknown component is rejected too.
      expectExecutionError(
        await call(`update_${NO_DP_SLUG}`, {
          documentId: seeded.documentId,
          data: { sections: [{ __component: 'mcpwrite.nope', title: 'x' }] },
        }),
        `update_${NO_DP_SLUG}`,
        /errors occurred|__component/
      );
      await expect(readSections()).resolves.toEqual([
        expect.objectContaining({ id: seeded.sections[0].id, title: 'Hero' }),
      ]);
    });

    test('a component { id } patch keeps the fields it omits', async () => {
      const english = await createEnglishDraft();

      expectToolOk(
        await call(`update_${DP_SLUG}`, {
          documentId: english.documentId,
          locale: 'en',
          data: { seo: { id: english.seo!.id, note: 'patched-note' } },
        })
      );

      const after = await findDp(english.documentId, 'en');
      expect(after?.seo).toMatchObject({
        id: english.seo!.id,
        label: 'shared-label',
        note: 'patched-note',
      });
    });

    test('D&P update clears a draft-required scalar and component with an explicit null', async () => {
      const english = await createEnglishDraft();
      expect(english).toMatchObject({ title: 'English', seo: { label: 'shared-label' } });

      // Omitting a key keeps the current value; only `null` clears it.
      expectToolOk(
        await call(`update_${DP_SLUG}`, {
          documentId: english.documentId,
          locale: 'en',
          data: { title: null, seo: null },
        })
      );

      const after = await findDp(english.documentId, 'en');
      expect(after).toMatchObject({ title: null, seo: null });
      // The keys that were not sent are kept.
      expect(after?.items).toHaveLength(1);
    });

    test('a D&P draft replacement of a component may omit its nested required aggregate', async () => {
      const english = await createEnglishDraft();

      // On an existing draft the server keeps update semantics for an id-less component, so
      // `promo.links` may be left out, as the schema allows.
      expectToolOk(
        await call(`update_${DP_SLUG}`, {
          documentId: english.documentId,
          locale: 'en',
          data: { promo: { label: 'English promo' } },
        })
      );
      const after = await findDp(english.documentId, 'en');
      expect(after?.promo).toMatchObject({ label: 'English promo' });
    });

    test('a dynamic-zone { id } patch keeps the fields it omits', async () => {
      const english = await createEnglishDraft();
      const [hero] = english.sections;

      expectToolOk(
        await call(`update_${DP_SLUG}`, {
          documentId: english.documentId,
          locale: 'en',
          data: { sections: [{ __component: HERO_COMPONENT, id: hero.id, subtitle: 'patched' }] },
        })
      );

      const after = await findDp(english.documentId, 'en');
      expect(after?.sections).toHaveLength(1);
      expect(after?.sections[0]).toMatchObject({
        id: hero.id,
        __component: HERO_COMPONENT,
        title: 'Hero',
        subtitle: 'patched',
      });
    });
  });

  describe('update that creates a locale', () => {
    test('a component id is refused, and the shared component stays intact', async () => {
      const english = await createEnglishDraft();

      // `createComponent` would drop the id and insert an empty row, which i18n then copies
      // to every locale because `seo` is shared.
      expectExecutionError(
        await call(`update_${DP_SLUG}`, {
          documentId: english.documentId,
          locale: 'fr',
          data: { title: 'Français', items: [], seo: { id: english.seo!.id } },
        }),
        `update_${DP_SLUG}`,
        'data.seo.id: this write creates a new version (a new locale, or the single type'
      );

      await expect(findDp(english.documentId, 'fr')).resolves.toBeNull();
      const after = await findDp(english.documentId, 'en');
      expect(after?.seo).toMatchObject({ label: 'shared-label', note: 'shared-note' });
    });

    test('a nested component id in a dynamic-zone entry is refused too', async () => {
      const english = await createEnglishDraft();

      expectExecutionError(
        await call(`update_${DP_SLUG}`, {
          documentId: english.documentId,
          locale: 'fr',
          data: {
            items: [],
            sections: [{ __component: HERO_COMPONENT, id: english.sections[0].id }],
          },
        }),
        `update_${DP_SLUG}`,
        'data.sections.0.id'
      );
      await expect(findDp(english.documentId, 'fr')).resolves.toBeNull();
    });

    test.each(['constructor', '__proto__'])(
      'a dynamic-zone entry with __component "%s" gets a normal error result',
      async (componentUid) => {
        // `__component` is untyped, so it reaches the component-id walk as sent. The lookup must
        // not resolve an `Object.prototype` member: the handler would throw a TypeError. The
        // entity validator rejects the unknown component instead.
        const english = await createEnglishDraft();

        expectExecutionError(
          await call(`update_${DP_SLUG}`, {
            documentId: english.documentId,
            locale: 'fr',
            data: { items: [], sections: [{ __component: componentUid }] },
          }),
          `update_${DP_SLUG}`,
          /errors occurred|__component/
        );
        await expect(findDp(english.documentId, 'fr')).resolves.toBeNull();
      }
    );

    test('a D&P required repeatable component is required, as the description says', async () => {
      const english = await createEnglishDraft();

      // The update schema marks `items` optional, but the new locale is a create, and drafts
      // do not relax required aggregates.
      expectExecutionError(
        await call(`update_${DP_SLUG}`, {
          documentId: english.documentId,
          locale: 'fr',
          data: { title: 'Français' },
        }),
        `update_${DP_SLUG}`,
        'items must be defined'
      );
      await expect(findDp(english.documentId, 'fr')).resolves.toBeNull();

      // An empty list satisfies it, and the shared `seo` is copied from the English locale.
      expectToolOk(
        await call(`update_${DP_SLUG}`, {
          documentId: english.documentId,
          locale: 'fr',
          data: { title: 'Français', items: [] },
        })
      );
      const french = await findDp(english.documentId, 'fr');
      expect(french).toMatchObject({ title: 'Français', items: [] });
      expect(french?.seo).toMatchObject({ label: 'shared-label', note: 'shared-note' });
    });

    test('a required repeatable component inside a sent component is required, as the description says', async () => {
      const english = await createEnglishDraft();

      // The new locale is a create, so `promo` is validated as a creation: unlike on an
      // existing draft, `promo.links` must be sent.
      expectExecutionError(
        await call(`update_${DP_SLUG}`, {
          documentId: english.documentId,
          locale: 'fr',
          data: { items: [], promo: { label: 'Promo FR' } },
        }),
        `update_${DP_SLUG}`,
        'links must be defined'
      );
      await expect(findDp(english.documentId, 'fr')).resolves.toBeNull();

      expectToolOk(
        await call(`update_${DP_SLUG}`, {
          documentId: english.documentId,
          locale: 'fr',
          data: { items: [], promo: { label: 'Promo FR', links: [] } },
        })
      );
      const french = await findDp(english.documentId, 'fr');
      expect(french?.promo).toMatchObject({ label: 'Promo FR' });
    });

    test('a required list nested under a shared list is still required, as the description says', async () => {
      const english = await createEnglishDraft();

      // `sharedRows` is shared, so the fill would supply the key, but a non-empty list that is
      // sent is kept as sent, and each entry is validated as a creation.
      expectExecutionError(
        await call(`update_${DP_SLUG}`, {
          documentId: english.documentId,
          locale: 'fr',
          data: { items: [], sharedRows: [{ label: 'Row FR' }] },
        }),
        `update_${DP_SLUG}`,
        'links must be defined'
      );
      await expect(findDp(english.documentId, 'fr')).resolves.toBeNull();

      expectToolOk(
        await call(`update_${DP_SLUG}`, {
          documentId: english.documentId,
          locale: 'fr',
          data: { items: [], sharedRows: [{ label: 'Row FR', links: [] }] },
        })
      );
      const french = await documents<{ sharedRows: Array<{ label: string }> } | null>(
        ctx.server,
        DP_UID,
        'findOne',
        { documentId: english.documentId, locale: 'fr', populate: ['sharedRows'] }
      );
      expect(french?.sharedRows).toEqual([expect.objectContaining({ label: 'Row FR' })]);
    });

    test('without D&P, a shared required field is copied, so only the localized one is required', async () => {
      const english = await documents<{ documentId: Data.DocumentID }>(
        ctx.server,
        I18N_UID,
        'create',
        { locale: 'en', data: { name: 'English', code: 'shared-code' } }
      );

      // The new locale is published, so its localized required `name` is checked...
      expectExecutionError(
        await call(`update_${I18N_SLUG}`, {
          documentId: english.documentId,
          locale: 'fr',
          data: {},
        }),
        `update_${I18N_SLUG}`,
        'name must be defined'
      );

      // ...but the shared `code` need not be sent: it is filled from the English locale.
      expectToolOk(
        await call(`update_${I18N_SLUG}`, {
          documentId: english.documentId,
          locale: 'fr',
          data: { name: 'Français' },
        })
      );
      const french = await documents<{ name: string; code: string } | null>(
        ctx.server,
        I18N_UID,
        'findOne',
        { documentId: english.documentId, locale: 'fr' }
      );
      expect(french).toMatchObject({ name: 'Français', code: 'shared-code' });
    });
  });

  describe('dynamic-zone round trip', () => {
    test('a zone read with get_* is written back as is, to-many relations included', async () => {
      const target = await documents<{ documentId: Data.DocumentID }>(
        ctx.server,
        NO_DP_UID,
        'create',
        { data: { title: 'target' } }
      );
      const other = await documents<{ documentId: Data.DocumentID }>(
        ctx.server,
        NO_DP_UID,
        'create',
        { data: { title: 'other' } }
      );

      // The array form, as `get_*` returns it: the server stores it as `{ set }`.
      expectToolOk(
        await call(`write_${SINGLE_SLUG}`, {
          locale: 'en',
          data: {
            blocks: [
              { __component: RELATED_COMPONENT, targets: [{ documentId: target.documentId }] },
            ],
          },
        })
      );

      const read = await call(`get_${SINGLE_SLUG}`, { locale: 'en' });
      expectToolOk(read);
      const blocks = (read.result?.structuredContent?.data as { blocks?: unknown[] } | undefined)
        ?.blocks;
      expect(blocks).toEqual([
        expect.objectContaining({
          __component: RELATED_COMPONENT,
          targets: [expect.objectContaining({ documentId: target.documentId })],
        }),
      ]);

      // Written back unchanged, then with the relation replaced, as an agent editing it would.
      expectToolOk(await call(`write_${SINGLE_SLUG}`, { locale: 'en', data: { blocks } }));
      const [entry] = blocks as Array<Record<string, unknown>>;
      expectToolOk(
        await call(`write_${SINGLE_SLUG}`, {
          locale: 'en',
          data: { blocks: [{ ...entry, targets: [{ documentId: other.documentId }] }] },
        })
      );

      const stored = await documents<{
        blocks: Array<{ targets: Array<{ documentId: Data.DocumentID }> }>;
      }>(ctx.server, SINGLE_UID, 'findFirst', {
        locale: 'en',
        populate: { blocks: { on: { [RELATED_COMPONENT]: { populate: ['targets'] } } } },
      });
      expect(stored.blocks).toHaveLength(1);
      expect(stored.blocks[0].targets.map((row) => row.documentId)).toEqual([other.documentId]);
    });

    test('an admin::user relation in a zone read with get_* is written back as is', async () => {
      const admin = await queryDb<{ id: Data.ID } | null>(ctx.server, 'admin::user', 'findOne', {
        where: { email: SUPER_ADMIN.email },
      });
      expect(admin).not.toBeNull();

      const storedReviewers = async () => {
        const stored = await documents<{
          blocks: Array<{ id: Data.ID; reviewers: Array<{ id: Data.ID }> }>;
        }>(ctx.server, SINGLE_UID, 'findFirst', {
          locale: 'en',
          populate: { blocks: { on: { [RELATED_COMPONENT]: { populate: ['reviewers'] } } } },
        });
        expect(stored.blocks).toHaveLength(1);
        return { entryId: stored.blocks[0].id, ids: stored.blocks[0].reviewers.map((r) => r.id) };
      };

      // An entry without reviewers, then one added with `connect`, by id: `get_*` shows admin
      // users only by their numeric id.
      expectToolOk(
        await call(`write_${SINGLE_SLUG}`, {
          locale: 'en',
          data: { blocks: [{ __component: RELATED_COMPONENT, reviewers: [] }] },
        })
      );
      const empty = await storedReviewers();
      expect(empty.ids).toEqual([]);

      expectToolOk(
        await call(`write_${SINGLE_SLUG}`, {
          locale: 'en',
          data: {
            blocks: [
              {
                __component: RELATED_COMPONENT,
                id: empty.entryId,
                reviewers: { connect: [{ id: admin!.id }] },
              },
            ],
          },
        })
      );
      await expect(storedReviewers()).resolves.toMatchObject({ ids: [admin!.id] });

      const read = await call(`get_${SINGLE_SLUG}`, { locale: 'en' });
      expectToolOk(read);
      const blocks = (read.result?.structuredContent?.data as { blocks?: unknown[] } | undefined)
        ?.blocks;
      // The user object, unshaped: an `id`, no documentId.
      expect(blocks).toEqual([
        expect.objectContaining({
          __component: RELATED_COMPONENT,
          reviewers: [expect.objectContaining({ id: admin!.id })],
        }),
      ]);

      // Written back unchanged: the server links that user by its `id`.
      expectToolOk(await call(`write_${SINGLE_SLUG}`, { locale: 'en', data: { blocks } }));
      await expect(storedReviewers()).resolves.toMatchObject({ ids: [admin!.id] });
    });

    test('a zone read with get_* is copied into create_*, its row ids dropped', async () => {
      const english = await createEnglishDraft();

      const read = await call(`get_${DP_SLUG}`, { documentId: english.documentId, locale: 'en' });
      expectToolOk(read);
      const sections = (
        read.result?.structuredContent?.data as
          { sections?: Array<Record<string, unknown>> } | undefined
      )?.sections;
      // `get_*` returns the entries with their row ids.
      expect(sections).toEqual([expect.objectContaining({ id: english.sections[0].id })]);

      expectToolOk(await call(`create_${DP_SLUG}`, { data: { items: [], sections } }));

      const rows = await documents<Array<{ documentId: Data.DocumentID; sections: SectionRow[] }>>(
        ctx.server,
        DP_UID,
        'findMany',
        { filters: { documentId: { $ne: english.documentId } }, populate: ['sections'] }
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].sections).toHaveLength(1);
      expect(rows[0].sections[0]).toMatchObject({
        __component: HERO_COMPONENT,
        title: 'Hero',
        subtitle: 'sub',
      });
      // A new row, not the copied one: the source entry keeps its own.
      expect(rows[0].sections[0].id).not.toBe(english.sections[0].id);
      const source = await findDp(english.documentId, 'en');
      expect(source?.sections[0]).toMatchObject({ id: english.sections[0].id, title: 'Hero' });
    });
  });

  describe('single-type write that creates', () => {
    test('the first write requires the required dynamic zone', async () => {
      expectExecutionError(
        await call(`write_${SINGLE_SLUG}`, { locale: 'en', data: { headline: 'Hello' } }),
        `write_${SINGLE_SLUG}`,
        'blocks must be defined'
      );
      await expect(queryDb(ctx.server, SINGLE_UID, 'count', {})).resolves.toBe(0);

      expectToolOk(
        await call(`write_${SINGLE_SLUG}`, {
          locale: 'en',
          data: { headline: 'Hello', blocks: [{ __component: CTA_COMPONENT, text: 'Go' }] },
        })
      );
      const rows = await queryDb<Array<{ headline: string }>>(
        ctx.server,
        SINGLE_UID,
        'findMany',
        {}
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].headline).toBe('Hello');
    });

    test('the first write and a new locale refuse component ids', async () => {
      expectExecutionError(
        await call(`write_${SINGLE_SLUG}`, {
          locale: 'en',
          data: { blocks: [], seo: { id: 1 } },
        }),
        `write_${SINGLE_SLUG}`,
        'data.seo.id'
      );
      await expect(queryDb(ctx.server, SINGLE_UID, 'count', {})).resolves.toBe(0);

      expectToolOk(
        await call(`write_${SINGLE_SLUG}`, {
          locale: 'en',
          data: { blocks: [], seo: { label: 'English seo' } },
        })
      );
      const [english] = await queryDb<Array<{ seo: SeoRow }>>(ctx.server, SINGLE_UID, 'findMany', {
        populate: ['seo'],
      });

      expectExecutionError(
        await call(`write_${SINGLE_SLUG}`, {
          locale: 'fr',
          data: { blocks: [], seo: { id: english.seo.id } },
        }),
        `write_${SINGLE_SLUG}`,
        'data.seo.id'
      );
      await expect(queryDb(ctx.server, SINGLE_UID, 'count', {})).resolves.toBe(1);
    });
  });

  describe('tools/list', () => {
    test('a D&P create schema leaves required fields out of `required` but keeps the hint', async () => {
      const tools = await mcp.listTools(token.accessKey);
      const createTool = findTool(tools, `create_${DP_SLUG}`);

      const data = (createTool.inputSchema?.properties as Record<string, any>)?.data;
      expect(data).toBeDefined();
      // `title` is required in the content type but not advertised as required on a D&P
      // create. `items` is: drafts do not relax required aggregates.
      expect(data.required ?? []).not.toContain('title');
      expect(data.required ?? []).toContain('items');
      expect(JSON.stringify(data.properties.title)).toContain('fill it in before publishing');
    });

    test('the `data` field of update and write names the fields required when they create', async () => {
      const tools = await mcp.listTools(token.accessKey);

      // D&P: only the required aggregates are checked on that draft create, including the
      // ones inside a component it sends.
      const dpUpdate = dataDescriptionOf(findTool(tools, `update_${DP_SLUG}`));
      expect(dpUpdate).toContain('A write that creates a new locale saves a draft');
      expect(dpUpdate).toContain(
        ': items; and inside a component you send, promo.links, sharedRows[].links ('
      );

      const singleWrite = dataDescriptionOf(findTool(tools, `write_${SINGLE_SLUG}`));
      expect(singleWrite).toContain('The first write of this single type saves a draft');
      expect(singleWrite).toContain(': blocks.');

      // A non-localized collection type never creates on update, so it gets no note.
      const noDpUpdate = findTool(tools, `update_${NO_DP_SLUG}`);
      expect(dataDescriptionOf(noDpUpdate)).not.toContain('although this schema marks them');
      expect(noDpUpdate.description).not.toContain('"data" field description');

      // Localized without D&P: a new locale copies the shared `code`, so only `name` is named.
      const i18nUpdate = findTool(tools, `update_${I18N_SLUG}`);
      expect(dataDescriptionOf(i18nUpdate)).toContain(
        'so a write that creates a new locale is published immediately: the server requires' +
          ' these fields on that create, although this schema marks them optional: name.'
      );
      expect(i18nUpdate.description).toContain(
        'a shared value you send is written to every locale; read the result back with get_*'
      );

      // The tool description is the same for every token: it points to `data`, naming nothing.
      for (const name of [`update_${DP_SLUG}`, `write_${SINGLE_SLUG}`, `update_${I18N_SLUG}`]) {
        const { description } = findTool(tools, name);
        expect(description).toContain('the "data" field description names any that you can write');
        expect(description).not.toContain('although this schema marks them optional');
      }
    });

    test('no tool names or offers a private field nested in a component', async () => {
      const tools = await mcp.listTools(token.accessKey);
      const advertised = JSON.stringify(tools);

      // `guarded.secretLinks` is a required list, so a create would need it, but it is private.
      expect(advertised).not.toContain('secretLinks');
      const guarded = (
        findTool(tools, `update_${DP_SLUG}`).inputSchema?.properties as Record<string, any>
      )?.data?.properties?.guarded;
      expect(JSON.stringify(guarded)).toContain('label');
    });

    test('a restricted token is not told about fields it cannot write', async () => {
      // `items` and `sharedRows` are left out: they stay required on the server, but naming
      // them to this token would describe fields its schema does not offer.
      const restrictedFields = ['title', 'subtitle', 'seo', 'sections', 'promo'];
      const adminPermissions = [CM_ACTIONS.create, CM_ACTIONS.update, CM_ACTIONS.read].map(
        (action) => fieldPermission(action, DP_UID, restrictedFields, LOCALES)
      );
      const res = await rq.post('/admin/admin-tokens', {
        body: { name: 'mcp-write-contracts-restricted', adminPermissions },
      });
      expect(res.status).toBe(201);
      const restricted: AdminToken = res.body.data;
      await mcp.initializeSession(restricted.accessKey);

      const tools = await mcp.listTools(restricted.accessKey);
      const dpUpdate = findTool(tools, `update_${DP_SLUG}`);
      const data = (dpUpdate.inputSchema?.properties as Record<string, any>)?.data;

      expect(dataDescriptionOf(dpUpdate)).toContain(
        'although this schema marks them optional: inside a component you send, promo.links.'
      );
      // Not by name in the tool description, the `data` description or the `data` properties
      // ("items" is also a JSON Schema keyword, so the schema is not searched as a string).
      for (const hidden of ['items', 'sharedRows']) {
        expect(dpUpdate.description).not.toContain(hidden);
        expect(dataDescriptionOf(dpUpdate)).not.toContain(hidden);
        expect(Object.keys(data.properties)).not.toContain(hidden);
      }
    });

    test('localized update and write descriptions name the new-locale fill and component ids', async () => {
      const tools = await mcp.listTools(token.accessKey);

      // The schema advertises shared fields as nullable, and that clear is a real write on an
      // existing locale. When the call creates the locale, `fillNonLocalizedAttributes` copies
      // shared values over an explicit `null` (it tests `isNil`); REST and the admin Content
      // Manager lose the clear the same way, so `tools/list` is where an agent can learn it.
      for (const name of [`update_${DP_SLUG}`, `write_${SINGLE_SLUG}`]) {
        const { description } = findTool(tools, name);
        expect(description).toContain('may be taken from an existing locale of the same document');
        expect(description).toContain('send components without "id" when creating one');
      }

      // A non-localized model has no new-locale branch.
      expect(findTool(tools, `update_${NO_DP_SLUG}`).description).not.toContain(
        'may be taken from an existing locale of the same document'
      );
    });
  });
});
