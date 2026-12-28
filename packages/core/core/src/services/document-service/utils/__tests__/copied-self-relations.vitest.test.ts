import { beforeEach, describe, expect, it } from 'vitest';

import { find, omit } from '../copied-self-relations';

const PAGE_UID = 'api::page.page';
const TAG_UID = 'api::tag.tag';
const LINK_UID = 'default.link';

const models: Record<string, { attributes: Record<string, unknown> }> = {
  [PAGE_UID]: {
    attributes: {
      parent: { type: 'relation', relation: 'oneToOne', target: PAGE_UID },
      single: { type: 'component', component: LINK_UID },
      sections: { type: 'component', repeatable: true, component: 'default.section' },
      zone: { type: 'dynamiczone', components: [LINK_UID] },
    },
  },
  'default.section': {
    attributes: { links: { type: 'component', repeatable: true, component: LINK_UID } },
  },
  [LINK_UID]: {
    attributes: {
      pages: { type: 'relation', relation: 'oneToMany', target: PAGE_UID },
      tag: { type: 'relation', relation: 'oneToOne', target: TAG_UID },
      column: { type: 'relation', relation: 'oneToOne', target: PAGE_UID, useJoinTable: false },
      morphs: { type: 'relation', relation: 'morphToMany' },
    },
  },
};

const findIn = (data: Record<string, unknown>) => find(PAGE_UID, 'self', data);

const inSingle = (attributeName: string) => [
  { componentUid: LINK_UID, componentPath: ['single'], attributeName },
];

describe('copied-self-relations', () => {
  beforeEach(() => {
    (global as any).strapi = { getModel: (uid: string) => models[uid] };
  });

  it.each([
    ['a documentId', 'self'],
    ['an entry', { id: 1, documentId: 'self' }],
    ['a list', ['other', { documentId: 'self' }]],
    ['set', { set: [{ documentId: 'self' }] }],
    ['connect', { connect: ['self'], disconnect: [] }],
  ])('finds a relation given as %s', (_shape, pages) => {
    expect(findIn({ single: { pages } })).toEqual(inSingle('pages'));
  });

  it.each([
    ['other documents', { pages: ['other'] }],
    ['no document', { pages: { connect: [], disconnect: [] }, tag: null }],
    ['an entry given by id', { pages: [{ id: 1 }] }],
    ['the same documentId in another content type', { tag: 'self' }],
    ['a disconnected document', { pages: { disconnect: ['self'] } }],
    ['a relation stored in a column', { column: { id: 1, documentId: 'self' } }],
  ])('ignores %s', (_case, single) => {
    expect(findIn({ single })).toEqual([]);
  });

  it('checks the type of a polymorphic relation', () => {
    const morphs = (type: string) => [{ documentId: 'self', __type: type }];

    expect(findIn({ single: { morphs: morphs(PAGE_UID) } })).toEqual(inSingle('morphs'));
    expect(findIn({ single: { morphs: morphs(TAG_UID) } })).toEqual([]);
  });

  it('gives the path of nested, repeatable and dynamic zone components', () => {
    const selfRelations = findIn({
      parent: 'self',
      single: null,
      sections: [{ links: [] }, { links: [{ pages: ['other'] }, { pages: ['self'] }] }],
      zone: [
        { __component: 'default.unregistered', pages: ['self'] },
        { __component: LINK_UID, pages: ['self'] },
      ],
    });

    expect(selfRelations.map(({ componentPath }) => componentPath.join('.'))).toEqual([
      'sections.1.links.1',
      'zone.1',
    ]);
  });

  it('omits the relations it found without changing the given data', () => {
    const data = { single: { pages: ['self'], tag: 'a' } };

    expect(omit(data, findIn(data))).toEqual({ single: { tag: 'a' } });
    expect(data).toEqual({ single: { pages: ['self'], tag: 'a' } });
  });
});
