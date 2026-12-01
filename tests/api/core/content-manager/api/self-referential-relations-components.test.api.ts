import type { Data, UID } from '@strapi/types';

import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import modelsUtils from 'api-tests/models';

const PAGE_UID: UID.ContentType = 'api::page.page';

const builder = createTestBuilder();
let strapi: any;
let rq: any;

const pageLink = (withRelations = false) => ({
  displayName: 'page-link',
  category: 'default',
  attributes: {
    label: { type: 'string' },
    ...(withRelations
      ? {
          page: { type: 'relation', relation: 'oneToOne', target: PAGE_UID },
          pages: { type: 'relation', relation: 'oneToMany', target: PAGE_UID },
        }
      : {}),
  },
});

const pageSection = {
  displayName: 'page-section',
  category: 'default',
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
};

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

const getPage = (documentId: Data.DocumentID, status: 'draft' | 'published') =>
  strapi.documents(PAGE_UID).findOne({ documentId, status, populate });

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
const expectMixedComponents = (entry: any, otherId: Data.ID) => {
  expect(entry.links.map((link: any) => link.label)).toEqual(['empty', 'other', 'self']);
  expect(entry.links[0].page).toBeNull();
  expect(entry.links[1].page?.id).toBe(otherId);
  expect(entry.links[2].page?.id).toBe(entry.id);
  expect(entry.blocks.map((block: any) => block.label ?? block.title)).toEqual([
    'dz other',
    'dz self',
    'section',
  ]);
  expect(entry.blocks[0].page?.id).toBe(otherId);
  expect(entry.blocks[1].page?.id).toBe(entry.id);
  expect(entry.blocks[2].links[0].page?.id).toBe(otherId);
  expect(entry.blocks[2].links[1].page?.id).toBe(entry.id);
};

const getRelatedIds = async (documentId: Data.DocumentID, status: 'draft' | 'published') => {
  const entry = await strapi
    .documents(PAGE_UID)
    .findOne({ documentId, status, populate: ['related'] });

  return { id: entry.id, related: entry.related.map((relation: any) => relation.id) };
};

// A raw id connect (or data left by older versions) can link one version of an entry to the
// other version of the same entry
const linkVersions = async (
  documentId: Data.DocumentID,
  from: 'draft' | 'published',
  to: 'draft' | 'published'
) => {
  const source = await getPage(documentId, from);
  const target = await getPage(documentId, to);
  const { joinTable } = strapi.db.metadata.get(PAGE_UID).attributes.related;

  await strapi.db.getConnection(joinTable.name).insert({
    [joinTable.joinColumn.name]: source.id,
    [joinTable.inverseJoinColumn.name]: target.id,
  });
};

const createPublishedSelfRelatedPage = async () => {
  const home = await createPage('Home');
  await updatePage(home, { title: 'Home', related: { connect: [{ documentId: home }] } });
  await runAction(home, 'publish');
  await updatePage(home, { title: 'Home - edited' });

  return home;
};

const toDocumentIds = (relations: Array<{ documentId: Data.DocumentID }> = []) =>
  relations.map((relation) => relation.documentId);

describe('CM API - Self-referential relations inside components with Draft & Publish', () => {
  beforeAll(async () => {
    await builder
      .addComponent(pageLink(false))
      .addComponent(pageSection)
      .addContentType(page)
      .build();

    // The component targets the content type that uses it, so add its relations once both exist
    await modelsUtils.modifyComponent(pageLink(true));

    strapi = await createStrapiInstance();
    rq = await createAuthRequest({ strapi });
  });

  afterAll(async () => {
    await strapi.destroy();
    await builder.cleanup();
  });

  test('A component relation to its own entry is kept on publish', async () => {
    const home = await createPage('Home');

    await updatePage(home, {
      title: 'Home',
      link: { label: 'Self', page: { connect: [{ documentId: home }] } },
    });

    await runAction(home, 'publish');

    const published = await getPage(home, 'published');
    expect(published.link.page?.documentId).toBe(home);

    // The relation points to the published version, not to the draft
    const publishedId = published.id;
    expect(published.link.page.id).toBe(publishedId);
  });

  test('The publish response includes the restored component self-relation', async () => {
    const home = await createPage('Home');

    await updatePage(home, {
      title: 'Home',
      link: { label: 'Self', page: { connect: [{ documentId: home }] } },
    });

    const { entries } = await strapi.documents(PAGE_UID).publish({ documentId: home, populate });

    expect(entries[0].link.page?.id).toBe(entries[0].id);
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
    expect(toDocumentIds(draft.link.pages)).toEqual([other, home, another]);

    await runAction(home, 'publish');

    const published = await getPage(home, 'published');
    expect(toDocumentIds(published.link.pages)).toEqual([other, home, another]);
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
    expect(published.link.page?.id).toBe(published.id);

    const draft = await getPage(home, 'draft');
    expect(draft.link.page?.id).toBe(draft.id);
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
    const linkMeta = strapi.db.metadata.get('default.page-link');
    const { joinTable } = linkMeta.attributes.page;

    await strapi.db
      .getConnection(joinTable.name)
      .where({ [joinTable.joinColumn.name]: published.link.id })
      .del();
    await strapi.db.getConnection(joinTable.name).insert({
      [joinTable.joinColumn.name]: published.link.id,
      [joinTable.inverseJoinColumn.name]: published.id,
    });

    await runAction(home, 'publish');

    const republished = await getPage(home, 'published');
    expect(republished.link.page?.id).toBe(republished.id);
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
    const { joinTable } = strapi.db.metadata.get('default.page-link').attributes.pages;

    await strapi.db.getConnection(joinTable.name).insert({
      [joinTable.joinColumn.name]: draft.link.id,
      [joinTable.inverseJoinColumn.name]: published.id,
    });

    await runAction(home, 'publish');

    const republished = await getPage(home, 'published');
    expect(republished.link.pages.map((relation: any) => relation.id)).toEqual([republished.id]);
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
    expect(draft.link.page?.id).toBe(draft.id);

    const published = await getPage(home, 'published');
    expect(published.link.page?.id).toBe(published.id);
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

    const { entries } = await strapi
      .documents(PAGE_UID)
      .discardDraft({ documentId: home, populate });

    const draft = await getPage(home, 'draft');
    expect(draft.title).toBe('Home');
    expect(toDocumentIds(draft.link.pages)).toEqual([other, home, another]);

    // The other entries resolve to their drafts, the entry to its new draft
    const otherDraft = await getPage(other, 'draft');
    const anotherDraft = await getPage(another, 'draft');
    expect(draft.link.pages.map((relation: any) => relation.id)).toEqual([
      otherDraft.id,
      draft.id,
      anotherDraft.id,
    ]);

    // The discard response includes the restored relations
    expect(toDocumentIds(entries[0].link.pages)).toEqual([other, home, another]);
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
