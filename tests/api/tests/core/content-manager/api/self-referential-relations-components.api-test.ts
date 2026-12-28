import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

interface Relation {
  id: Data.ID;
  documentId: Data.DocumentID;
}

interface PageLink {
  id: Data.ID;
  label?: string;
  page?: Relation | null;
  pages?: Relation[];
}

interface Block extends PageLink {
  __component: string;
  title?: string;
  links?: PageLink[];
}

interface PageEntry {
  id: Data.ID;
  documentId: Data.DocumentID;
  title: string;
  link?: PageLink | null;
  links: PageLink[];
  blocks: Block[];
  related?: Relation[];
}

type Status = 'draft' | 'published';

const PAGE_UID: UID.ContentType = 'api::page.page';
const script = 'self-referential-relations-components';

let ctx: TestApp;
let rq: Rq;

const pageLink = {
  displayName: 'page-link',
  attributes: {
    label: { type: 'string' },
    page: { type: 'relation', relation: 'oneToOne', target: PAGE_UID },
    pages: { type: 'relation', relation: 'oneToMany', target: PAGE_UID },
  },
};

const pageSection = {
  displayName: 'page-section',
  attributes: {
    title: { type: 'string' },
    links: { type: 'component', repeatable: true, component: 'default.page-link' },
  },
};

const page = {
  displayName: 'page',
  singularName: 'page',
  pluralName: 'pages',
  kind: 'collectionType',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
    related: { type: 'relation', relation: 'oneToMany', target: PAGE_UID },
    link: { type: 'component', repeatable: false, component: 'default.page-link' },
    links: { type: 'component', repeatable: true, component: 'default.page-link' },
    blocks: {
      type: 'dynamiczone',
      components: ['default.page-link', 'default.page-section'],
    },
  },
} as const;

const populate = {
  link: { populate: ['page', 'pages'] },
  links: { populate: ['page', 'pages'] },
  blocks: {
    on: {
      'default.page-link': { populate: ['page', 'pages'] },
      'default.page-section': { populate: { links: { populate: ['page', 'pages'] } } },
    },
  },
};

const createPage = async (title: string): Promise<Data.DocumentID> => {
  const res = await rq({
    method: 'POST',
    url: `/content-manager/collection-types/${PAGE_UID}`,
    body: { title },
  });

  expect(res.statusCode).toBe(201);
  return res.body.data.documentId;
};

const updatePage = async (documentId: Data.DocumentID, body: Record<string, unknown>) => {
  const res = await rq({
    method: 'PUT',
    url: `/content-manager/collection-types/${PAGE_UID}/${documentId}`,
    body,
  });

  expect(res.statusCode).toBe(200);
};

const runAction = async (documentId: Data.DocumentID, action: 'publish' | 'discard') => {
  const res = await rq({
    method: 'POST',
    url: `/content-manager/collection-types/${PAGE_UID}/${documentId}/actions/${action}`,
  });

  expect(res.body.error).toBeUndefined();
  expect(res.statusCode).toBe(200);
};

const getPage = (documentId: Data.DocumentID, status: Status) =>
  documents<PageEntry>(ctx.server, PAGE_UID, 'findOne', { documentId, status, populate });

const insertJoinRow = (args: {
  uid: UID.Schema;
  attribute: string;
  joinId: Data.ID;
  inverseId: Data.ID;
  replace?: boolean;
}) => runInServer(ctx.server, script, 'insertJoinRow', args);

// Each list mixes self-links with links to another page and empty instances
const mixedComponents = (home: Data.DocumentID, other: Data.DocumentID) => ({
  links: [
    { label: 'empty' },
    { label: 'other', page: { connect: [{ documentId: other }] } },
    { label: 'self', page: { connect: [{ documentId: home }] } },
  ],
  blocks: [
    {
      __component: 'default.page-link',
      label: 'dz other',
      page: { connect: [{ documentId: other }] },
    },
    {
      __component: 'default.page-link',
      label: 'dz self',
      page: { connect: [{ documentId: home }] },
    },
    {
      __component: 'default.page-section',
      title: 'section',
      links: [
        { label: 'nested other', page: { connect: [{ documentId: other }] } },
        { label: 'nested self', page: { connect: [{ documentId: home }] } },
      ],
    },
  ],
});

// Each instance keeps its own target: a swap would move the self-link to another item
const expectMixedComponents = (entry: PageEntry, otherId: Data.ID) => {
  expect(entry.links.map((link) => link.label)).toEqual(['empty', 'other', 'self']);
  expect(entry.links[0].page).toBeNull();
  expect(entry.links[1].page?.id).toBe(otherId);
  expect(entry.links[2].page?.id).toBe(entry.id);
  expect(entry.blocks.map((block) => block.label ?? block.title)).toEqual([
    'dz other',
    'dz self',
    'section',
  ]);
  expect(entry.blocks[0].page?.id).toBe(otherId);
  expect(entry.blocks[1].page?.id).toBe(entry.id);
  expect(entry.blocks[2].links?.[0].page?.id).toBe(otherId);
  expect(entry.blocks[2].links?.[1].page?.id).toBe(entry.id);
};

const getRelatedIds = async (documentId: Data.DocumentID, status: Status) => {
  const entry = await documents<PageEntry>(ctx.server, PAGE_UID, 'findOne', {
    documentId,
    status,
    populate: ['related'],
  });

  return { id: entry.id, related: (entry.related ?? []).map((relation) => relation.id) };
};

// A raw id connect (or data left by older versions) can link one version of an entry to the
// other version of the same entry
const linkVersions = async (documentId: Data.DocumentID, from: Status, to: Status) => {
  const source = await getPage(documentId, from);
  const target = await getPage(documentId, to);

  await insertJoinRow({
    uid: PAGE_UID,
    attribute: 'related',
    joinId: source.id,
    inverseId: target.id,
  });
};

const createPublishedSelfRelatedPage = async () => {
  const home = await createPage('Home');
  await updatePage(home, { title: 'Home', related: { connect: [{ documentId: home }] } });
  await runAction(home, 'publish');
  await updatePage(home, { title: 'Home - edited' });

  return home;
};

const toDocumentIds = (relations: Relation[] = []) =>
  relations.map((relation) => relation.documentId);

describe('CM API - Self-referential relations inside components with Draft & Publish', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-self-referential-relations-components',
      scaffold(app) {
        // The component targets the content type that uses it: the old test added its relations
        // once both existed, the scaffold writes them at once
        scaffoldComponent(app, { uid: 'default.page-link', ...pageLink });
        scaffoldComponent(app, { uid: 'default.page-section', ...pageSection });
        scaffoldContentType(app, page);
        scaffoldServerScript(app, path.join(__dirname, `server/${script}.js`));
      },
    });

    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  test('A component relation to its own entry is kept on publish', async () => {
    const home = await createPage('Home');

    await updatePage(home, {
      title: 'Home',
      link: { label: 'Self', page: { connect: [{ documentId: home }] } },
    });

    await runAction(home, 'publish');

    const published = await getPage(home, 'published');
    expect(published.link?.page?.documentId).toBe(home);

    // The relation points to the published version, not to the draft
    expect(published.link?.page?.id).toBe(published.id);
  });

  test('The publish response includes the restored component self-relation', async () => {
    const home = await createPage('Home');

    await updatePage(home, {
      title: 'Home',
      link: { label: 'Self', page: { connect: [{ documentId: home }] } },
    });

    const { entries } = await documents<{ entries: PageEntry[] }>(ctx.server, PAGE_UID, 'publish', {
      documentId: home,
      populate,
    });

    expect(entries[0].link?.page?.id).toBe(entries[0].id);
  });

  test('Repeatable, dynamic zone and nested component self-relations are kept on publish', async () => {
    const other = await createPage('Other');
    await runAction(other, 'publish');

    const home = await createPage('Home');
    await updatePage(home, { title: 'Home', ...mixedComponents(home, other) });

    await runAction(home, 'publish');

    const otherPublished = await getPage(other, 'published');
    expectMixedComponents(await getPage(home, 'published'), otherPublished.id);
  });

  test('Repeatable, dynamic zone and nested component self-relations are kept on discard draft', async () => {
    const other = await createPage('Other');
    await runAction(other, 'publish');

    const home = await createPage('Home');
    await updatePage(home, { title: 'Home', ...mixedComponents(home, other) });
    await runAction(home, 'publish');

    await updatePage(home, { title: 'Home - edited', links: [], blocks: [] });

    await runAction(home, 'discard');

    const draft = await getPage(home, 'draft');
    expect(draft.title).toBe('Home');

    const otherDraft = await getPage(other, 'draft');
    expectMixedComponents(draft, otherDraft.id);
  });

  test('Order of a to-many component relation mixing self and other entries is kept on publish', async () => {
    const other = await createPage('Other');
    const another = await createPage('Another');
    await runAction(other, 'publish');
    await runAction(another, 'publish');

    const home = await createPage('Home');
    await updatePage(home, {
      title: 'Home',
      link: {
        label: 'mixed',
        pages: {
          connect: [{ documentId: other }, { documentId: home }, { documentId: another }],
        },
      },
    });

    const draft = await getPage(home, 'draft');
    expect(toDocumentIds(draft.link?.pages)).toEqual([other, home, another]);

    await runAction(home, 'publish');

    const published = await getPage(home, 'published');
    expect(toDocumentIds(published.link?.pages)).toEqual([other, home, another]);
  });

  test('Republishing an entry whose published component links to itself succeeds', async () => {
    const home = await createPage('Home');

    await updatePage(home, {
      title: 'Home',
      link: { label: 'Self', page: { connect: [{ documentId: home }] } },
    });

    await runAction(home, 'publish');

    await updatePage(home, { title: 'Home - edited' });

    // The second publish deletes the published component that holds the link: it must not be
    // restored on the deleted component (foreign key error) but on the new one
    await runAction(home, 'publish');

    const published = await getPage(home, 'published');
    expect(published.title).toBe('Home - edited');
    expect(published.link?.page?.id).toBe(published.id);

    const draft = await getPage(home, 'draft');
    expect(draft.link?.page?.id).toBe(draft.id);
  });

  test('Republishing an entry migrated from v4 (published component already linked to itself) succeeds', async () => {
    const home = await createPage('Home');

    await updatePage(home, {
      title: 'Home',
      link: { label: 'Self', page: { connect: [{ documentId: home }] } },
    });
    await runAction(home, 'publish');

    // Reproduce the state the v5 migration leaves: the published component links to the
    // published entry. Insert the row directly so this does not depend on the publish fix.
    const published = await getPage(home, 'published');

    await insertJoinRow({
      uid: 'default.page-link',
      attribute: 'page',
      joinId: published.link!.id,
      inverseId: published.id,
      replace: true,
    });

    await runAction(home, 'publish');

    const republished = await getPage(home, 'published');
    expect(republished.link?.page?.id).toBe(republished.id);
  });

  test('Republishing succeeds when a linked component also targets the published version of its own entry', async () => {
    const home = await createPage('Home');

    await updatePage(home, {
      title: 'Home',
      link: { label: 'Self', pages: { connect: [{ documentId: home }] } },
    });
    await runAction(home, 'publish');

    // A raw id connect (or data left by older versions) can link the draft component to the
    // published version of its own entry
    const published = await getPage(home, 'published');
    const draft = await getPage(home, 'draft');

    await insertJoinRow({
      uid: 'default.page-link',
      attribute: 'pages',
      joinId: draft.link!.id,
      inverseId: published.id,
    });

    await runAction(home, 'publish');

    const republished = await getPage(home, 'published');
    expect(republished.link?.pages?.map((relation) => relation.id)).toEqual([republished.id]);
  });

  test('A component relation to its own entry is kept on discard draft', async () => {
    const home = await createPage('Home');

    await updatePage(home, {
      title: 'Home',
      link: { label: 'Self', page: { connect: [{ documentId: home }] } },
    });
    await runAction(home, 'publish');

    await updatePage(home, { title: 'Home - edited' });

    await runAction(home, 'discard');

    const draft = await getPage(home, 'draft');
    expect(draft.title).toBe('Home');
    expect(draft.link?.page?.id).toBe(draft.id);

    const published = await getPage(home, 'published');
    expect(published.link?.page?.id).toBe(published.id);
  });

  test('Order and draft targets of a to-many component relation mixing self and other entries are kept on discard draft', async () => {
    const other = await createPage('Other');
    const another = await createPage('Another');
    await runAction(other, 'publish');
    await runAction(another, 'publish');

    const home = await createPage('Home');
    await updatePage(home, {
      title: 'Home',
      link: {
        label: 'mixed',
        pages: {
          connect: [{ documentId: other }, { documentId: home }, { documentId: another }],
        },
      },
    });
    await runAction(home, 'publish');

    await updatePage(home, { title: 'Home - edited' });

    const { entries } = await documents<{ entries: PageEntry[] }>(
      ctx.server,
      PAGE_UID,
      'discardDraft',
      { documentId: home, populate }
    );

    const draft = await getPage(home, 'draft');
    expect(draft.title).toBe('Home');
    expect(toDocumentIds(draft.link?.pages)).toEqual([other, home, another]);

    // The other entries resolve to their drafts, the entry to its new draft
    const otherDraft = await getPage(other, 'draft');
    const anotherDraft = await getPage(another, 'draft');
    expect(draft.link?.pages?.map((relation) => relation.id)).toEqual([
      otherDraft.id,
      draft.id,
      anotherDraft.id,
    ]);

    // The discard response includes the restored relations
    expect(toDocumentIds(entries[0].link?.pages)).toEqual([other, home, another]);
  });

  test.each([
    ['publish', 'draft', 'published'],
    ['publish', 'published', 'draft'],
    ['discard', 'published', 'draft'],
    ['discard', 'draft', 'published'],
  ] as const)(
    'A content-type self-relation is kept on %s when the %s version also links to the %s version',
    async (action, from, to) => {
      const home = await createPublishedSelfRelatedPage();
      await linkVersions(home, from, to);

      await runAction(home, action);

      // The version written by the action links to itself only
      const written = await getRelatedIds(home, action === 'publish' ? 'published' : 'draft');
      expect(written.related).toEqual([written.id]);
    }
  );
});
