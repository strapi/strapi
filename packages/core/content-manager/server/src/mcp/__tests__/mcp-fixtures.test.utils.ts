import { Ability, AbilityBuilder } from '@casl/ability';
import type { Core } from '@strapi/types';

import { type ContentManagerModelForMcp } from '../derive-content-type-mcp-tools';
import { ACTIONS } from '../../services/permission-checker';

// ---------------------------------------------------------------------------
// Shared fixtures for the MCP test suites.
//
// `derive-content-type-mcp-tools.test.ts` covers tool derivation and handlers;
// the `data-schema-*.test.ts` suites cover the `data` schema builder. All need the same
// mock Strapi instance, model builders and request context, so they live here
// rather than being duplicated. The `.test.utils.ts` suffix keeps Jest from running this
// file and the build (`**/*.test.*`) from publishing it.
// ---------------------------------------------------------------------------

export type TestAttrs = ContentManagerModelForMcp['attributes'];

export const mockStrapi = {
  get: jest.fn(() => ({ get: jest.fn(() => undefined) })),
  components: {
    'shared.seo': {
      attributes: {
        title: { type: 'string' },
        description: { type: 'text' },
        url: { type: 'text' },
      },
    },
    'shared.nested': {
      attributes: {
        label: { type: 'string' },
        inner: { type: 'component', component: 'shared.seo' },
      },
    },
    'shared.circular': {
      attributes: {
        name: { type: 'string' },
        self: { type: 'component', component: 'shared.circular' },
      },
    },
    'shared.reqseo': {
      attributes: {
        title: { type: 'string', required: true },
        author: {
          type: 'relation',
          relation: 'manyToOne',
          target: 'api::author.author',
          required: true,
        },
      },
    },
    // Second component with a required leaf, so dynamic-zone tests can assert that the
    // `__component` union picks the right branch rather than accepting any shape.
    'shared.hero': {
      attributes: {
        title: { type: 'string', required: true },
        subtitle: { type: 'string' },
      },
    },
    // Required aggregates nested in a component: the create projection keeps their keys
    // required, except on a draft replacement, which the server validates as an update.
    'shared.withlists': {
      attributes: {
        label: { type: 'string' },
        links: { type: 'component', component: 'shared.seo', repeatable: true, required: true },
        blocks: { type: 'dynamiczone', components: ['shared.hero'], required: true },
      },
    },
    // Fields a write schema must never offer: private, not writable, not visible.
    'shared.guarded': {
      attributes: {
        label: { type: 'string' },
        secret: { type: 'string', private: true },
        computed: { type: 'string', writable: false },
        internal: { type: 'string', visible: false },
        links: { type: 'component', component: 'shared.seo', repeatable: true, required: true },
        secretLinks: {
          type: 'component',
          component: 'shared.seo',
          repeatable: true,
          required: true,
          private: true,
        },
        computedLinks: {
          type: 'component',
          component: 'shared.seo',
          repeatable: true,
          required: true,
          writable: false,
        },
      },
    },
  },
} as unknown as Core.Strapi;

export const baseModel = (
  overrides: Partial<ContentManagerModelForMcp>
): ContentManagerModelForMcp => ({
  uid: 'api::article.article',
  kind: 'collectionType',
  apiID: 'article',
  options: {},
  attributes: {},
  ...overrides,
});

/** Helper: build a minimal model object for isWritableAttribute calls in tests. */
export const makeModel = (attrs: TestAttrs): ContentManagerModelForMcp => ({
  uid: 'api::test.test',
  kind: 'collectionType',
  apiID: 'test',
  options: {},
  attributes: attrs,
});

/** Helper: same as makeModel but with draft-and-publish enabled (create resolves to a draft). */
export const makeDpModel = (attrs: TestAttrs): ContentManagerModelForMcp => ({
  uid: 'api::test.test',
  kind: 'collectionType',
  apiID: 'test',
  options: { draftAndPublish: true },
  attributes: attrs,
});

export const makeUserAbility = (canResult = true): Ability => {
  const { can, build } = new AbilityBuilder(Ability);

  if (canResult === true) {
    can('manage', 'all');
  }

  return build();
};

export const makeFieldRestrictedAbility = (
  permittedFields: string[],
  uid = 'api::article.article'
): Ability => {
  const { can, build } = new AbilityBuilder(Ability);

  for (const action of Object.values(ACTIONS)) {
    for (const field of permittedFields) {
      can(action, uid, field);
    }
  }

  return build();
};

export const mockUser = { id: 42 };
export const mockContext = { userAbility: makeUserAbility(), user: mockUser };
