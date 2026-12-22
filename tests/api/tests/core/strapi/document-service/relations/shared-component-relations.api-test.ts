/**
 * Publishing (or discarding) an entry re-points the unidirectional relations that target it.
 * For relations held by components, the document service first resolves which entry owns each
 * component instance, and only propagates the relation when that owner has no draft & publish.
 *
 * A component reused across many content types (e.g. a "link" block in dynamic zones) makes that
 * ownership lookup the dominant cost of a publish. This suite checks the outcome for every kind of
 * owner, and that the number of lookup queries depends on the schema, not on the amount of content.
 */
// The Document Service is what this file tests: it calls it through `documents()` and a server
// script, in the server.
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ComponentDefinition,
  type ContentTypeDefinition,
  type DocumentMethod,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../../../helpers';
import type { Fixture } from '../../utils/fixtures';

let ctx: TestApp;

const SCRIPT = 'shared-component-relations';

const TARGET_UID: UID.ContentType = 'api::target.target';
const LINK_UID: UID.Component = 'default.link';
const CARD_UID: UID.Component = 'default.card';

const HOSTS = [
  { name: 'dp-host-a', draftAndPublish: true },
  { name: 'dp-host-b', draftAndPublish: true },
  { name: 'plain-host-a', draftAndPublish: false },
  { name: 'plain-host-b', draftAndPublish: false },
];

const hostUid = (name: string): UID.ContentType => `api::${name}.${name}`;

const targetModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'target',
  pluralName: 'targets',
  displayName: 'Target',
  draftAndPublish: true,
  attributes: {
    name: { type: 'string' },
  },
};

const linkComponent: ComponentDefinition = {
  uid: LINK_UID,
  displayName: 'link',
  attributes: {
    label: { type: 'string' },
    target: { type: 'relation', relation: 'oneToOne', target: TARGET_UID },
  },
};

const cardComponent: ComponentDefinition = {
  uid: CARD_UID,
  displayName: 'card',
  attributes: {
    title: { type: 'string' },
    link: { type: 'component', component: LINK_UID },
  },
};

const hostModels: ContentTypeDefinition[] = HOSTS.map(({ name, draftAndPublish }) => ({
  kind: 'collectionType',
  singularName: name,
  pluralName: `${name}s`,
  displayName: name,
  draftAndPublish,
  attributes: {
    name: { type: 'string' },
    blocks: { type: 'dynamiczone', components: [LINK_UID, CARD_UID] },
  },
}));

const populateBlocks = {
  blocks: {
    on: {
      [LINK_UID]: { fields: ['label'] },
      [CARD_UID]: { populate: { link: { fields: ['label'] } } },
    },
  },
};

/**
 * Link instances created so far, keyed by whether their owning entry has draft & publish.
 * Only the draft versions matter: those are the ones linked to the draft target.
 */
const linkIds: { draftAndPublishOwner: Data.ID[]; plainOwner: Data.ID[]; orphan: Data.ID } = {
  draftAndPublishOwner: [],
  plainOwner: [],
  orphan: 0,
};

const createHostEntries = async (count: number, targetDocumentId: Data.DocumentID) => {
  for (const { name, draftAndPublish } of HOSTS) {
    for (let i = 0; i < count; i += 1) {
      const entry = await documents<Fixture>(ctx.server, hostUid(name), 'create', {
        data: {
          name: `${name}-${i}`,
          blocks: [
            {
              __component: LINK_UID,
              label: 'direct',
              target: { documentId: targetDocumentId },
            },
            {
              __component: CARD_UID,
              title: 'card',
              link: { label: 'nested', target: { documentId: targetDocumentId } },
            },
          ],
        },
        populate: populateBlocks,
      });

      const [direct, card] = entry.blocks;
      const bucket = draftAndPublish ? linkIds.draftAndPublishOwner : linkIds.plainOwner;
      bucket.push(direct.id, card.link.id);
    }
  }
};

const getLinksTargeting = async (targetId: Data.ID) => {
  const ids = await runInServer<Data.ID[]>(ctx.server, SCRIPT, 'linksTargeting', { targetId });
  return ids.sort((a, b) => Number(a) - Number(b));
};

/**
 * Leave a single relation row for this link, pointing at one target version.
 * Creating against a published document also stores a draft row; discard must see
 * a published-only row.
 */
const pointLinkOnlyAt = (linkId: Data.ID, targetId: Data.ID) =>
  runInServer(ctx.server, SCRIPT, 'pointLinkOnlyAt', { linkId, targetId });

type TargetVersion = { id: Data.ID; publishedAt: string | null };

const getTargetVersions = async () => {
  const versions = await queryDb<TargetVersion[]>(ctx.server, TARGET_UID, 'findMany', {
    where: { name: 'Target' },
  });
  return {
    draft: versions.find((version) => version.publishedAt === null)!,
    published: versions.find((version) => version.publishedAt !== null)!,
  };
};

/**
 * Runs `strapi.documents(TARGET_UID)[method](params)` and returns the SQL of every query it
 * issued.
 */
const captureQueries = (method: DocumentMethod, params: Record<string, unknown>) =>
  runInServer<string[]>(ctx.server, SCRIPT, 'captureQueries', {
    uid: TARGET_UID,
    method,
    params,
  });

const isSchemaQuery = (sql: string) => /sqlite_master|information_schema|pg_catalog/i.test(sql);

// Ownership lookups read the owning entry id out of a `_cmps` table, which Postgres qualifies with
// its schema. Match them by shape: entry events populate their entry after commit without being
// awaited, so their `_cmps` reads can overlap the next publish.
const isOwnershipLookup = (sql: string) =>
  /^select [`"]entity_id[`"].* from ([`"]\w+[`"]\.)?[`"]\w+_cmps[`"]/.test(sql);

const sortIds = (ids: Data.ID[]) => [...ids].sort((a, b) => Number(a) - Number(b));

describe('Document Service relations held by a component shared across content types', () => {
  let targetDocumentId: Data.DocumentID;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'document-service-relations-shared-component-relations',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/shared-component-relations.js'));
        scaffoldContentType(app, targetModel);
        scaffoldComponent(app, linkComponent);
        scaffoldComponent(app, cardComponent);
        hostModels.forEach((model) => scaffoldContentType(app, model));
      },
    });

    const target = await documents<Fixture>(ctx.server, TARGET_UID, 'create', {
      data: { name: 'Target' },
    });
    targetDocumentId = target.documentId;

    await createHostEntries(2, targetDocumentId);

    // A link instance that no entry owns
    const orphan = await queryDb<Fixture>(ctx.server, LINK_UID, 'create', {
      data: { label: 'orphan', target: target.id },
    });
    linkIds.orphan = orphan.id;
  });

  afterAll(stopAllServers);

  test('propagates relations to the published target only for links without a draft & publish owner', async () => {
    const queries = await captureQueries('publish', { documentId: targetDocumentId });

    const { draft, published } = await getTargetVersions();

    expect(await getLinksTargeting(published.id)).toEqual(
      sortIds([...linkIds.plainOwner, linkIds.orphan])
    );
    expect(await getLinksTargeting(draft.id)).toEqual(
      sortIds([...linkIds.draftAndPublishOwner, ...linkIds.plainOwner, linkIds.orphan])
    );

    expect(queries.filter(isSchemaQuery)).toEqual([]);
  });

  test('runs the same number of ownership lookups regardless of how many instances there are', async () => {
    const lookupsBefore = (
      await captureQueries('publish', { documentId: targetDocumentId })
    ).filter(isOwnershipLookup);

    await createHostEntries(5, targetDocumentId);

    const queries = await captureQueries('publish', { documentId: targetDocumentId });
    const lookupsAfter = queries.filter(isOwnershipLookup);

    expect(lookupsBefore.length).toBeGreaterThan(0);
    expect(lookupsAfter).toHaveLength(lookupsBefore.length);
    expect(queries.filter(isSchemaQuery)).toEqual([]);

    const { published } = await getTargetVersions();
    expect(await getLinksTargeting(published.id)).toEqual(
      sortIds([...linkIds.plainOwner, linkIds.orphan])
    );
  });

  test('keeps every link on the draft target when the draft is discarded', async () => {
    const queries = await captureQueries('discardDraft', { documentId: targetDocumentId });

    const { draft } = await getTargetVersions();

    expect(await getLinksTargeting(draft.id)).toEqual(
      sortIds([...linkIds.draftAndPublishOwner, ...linkIds.plainOwner, linkIds.orphan])
    );
    expect(queries.filter(isSchemaQuery)).toEqual([]);
  });

  test('copies a published-only relation onto the new draft only when the owner has no draft and publish', async () => {
    await documents(ctx.server, TARGET_UID, 'publish', { documentId: targetDocumentId });
    const before = await getTargetVersions();

    const plain = await documents<Fixture>(ctx.server, hostUid('plain-host-a'), 'create', {
      data: {
        name: 'published-only-plain',
        blocks: [
          {
            __component: LINK_UID,
            label: 'published-only-plain',
            target: { documentId: targetDocumentId },
          },
        ],
      },
      populate: populateBlocks,
    });
    const dp = await documents<Fixture>(ctx.server, hostUid('dp-host-a'), 'create', {
      data: {
        name: 'published-only-dp',
        blocks: [
          {
            __component: LINK_UID,
            label: 'published-only-dp',
            target: { documentId: targetDocumentId },
          },
        ],
      },
      populate: populateBlocks,
    });

    const plainLinkId: Data.ID = plain.blocks[0].id;
    const dpLinkId: Data.ID = dp.blocks[0].id;

    // Creating against the document id stores a draft row as well. Leave only the
    // published row, so discard has to decide whether to copy it.
    await pointLinkOnlyAt(plainLinkId, before.published.id);
    await pointLinkOnlyAt(dpLinkId, before.published.id);

    const draftLinksBefore = await getLinksTargeting(before.draft.id);
    expect(draftLinksBefore).not.toContain(plainLinkId);
    expect(draftLinksBefore).not.toContain(dpLinkId);
    expect(await getLinksTargeting(before.published.id)).toEqual(
      expect.arrayContaining([plainLinkId, dpLinkId])
    );

    await documents(ctx.server, TARGET_UID, 'discardDraft', { documentId: targetDocumentId });

    const after = await getTargetVersions();
    const newDraftLinks = await getLinksTargeting(after.draft.id);
    const publishedLinks = await getLinksTargeting(after.published.id);

    expect(newDraftLinks).toContain(plainLinkId);
    expect(newDraftLinks).not.toContain(dpLinkId);
    expect(publishedLinks).toEqual(expect.arrayContaining([plainLinkId, dpLinkId]));
  });
});
