import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
  type SeedPlan,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

/**
 * `GET /content-manager/single-types/:model` for every kind of user, entry state and query, with
 * the status each one answers.
 */
const SINGLE_TYPE: UID.SingleType = 'api::matrix-homepage.matrix-homepage';
const URL = `/content-manager/single-types/${SINGLE_TYPE}`;

const singleType: ContentTypeDefinition = {
  kind: 'singleType',
  displayName: 'Matrix homepage',
  singularName: 'matrix-homepage',
  pluralName: 'matrix-homepages',
  draftAndPublish: true,
  pluginOptions: { i18n: { localized: true } },
  attributes: {
    title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
  },
};

type User = 'creator' | 'frCreator' | 'reader' | 'frReader' | 'noRead';
type State = 'none' | 'enDraft' | 'enPublished';

const QUERIES = [
  '',
  '?locale=fr',
  '?locale=xx',
  '?status=published',
  '?status=bogus',
  '?locale=en&status=draft',
] as const;

/**
 * When nobody created the entry, every user who can read the single type gets 404, whether or not
 * they can create it. `status=bogus` is refused (400) first. `frCreator` answers like `creator`:
 * the server checks create on the model, not on the locale.
 */
const EXPECTED: Record<User, Record<State, Record<(typeof QUERIES)[number], number>>> = {
  creator: {
    none: {
      '': 404,
      '?locale=fr': 404,
      '?locale=xx': 404,
      '?status=published': 404,
      '?status=bogus': 400,
      '?locale=en&status=draft': 404,
    },
    enDraft: {
      '': 200,
      '?locale=fr': 200,
      '?locale=xx': 200,
      '?status=published': 200,
      '?status=bogus': 400,
      '?locale=en&status=draft': 200,
    },
    enPublished: {
      '': 200,
      '?locale=fr': 200,
      '?locale=xx': 200,
      '?status=published': 200,
      '?status=bogus': 400,
      '?locale=en&status=draft': 200,
    },
  },
  frCreator: {
    none: {
      '': 404,
      '?locale=fr': 404,
      '?locale=xx': 404,
      '?status=published': 404,
      '?status=bogus': 400,
      '?locale=en&status=draft': 404,
    },
    enDraft: {
      '': 200,
      '?locale=fr': 200,
      '?locale=xx': 200,
      '?status=published': 200,
      '?status=bogus': 400,
      '?locale=en&status=draft': 200,
    },
    enPublished: {
      '': 200,
      '?locale=fr': 200,
      '?locale=xx': 200,
      '?status=published': 200,
      '?status=bogus': 400,
      '?locale=en&status=draft': 200,
    },
  },
  reader: {
    none: {
      '': 404,
      '?locale=fr': 404,
      '?locale=xx': 404,
      '?status=published': 404,
      '?status=bogus': 400,
      '?locale=en&status=draft': 404,
    },
    enDraft: {
      '': 200,
      '?locale=fr': 403,
      '?locale=xx': 403,
      '?status=published': 403,
      '?status=bogus': 400,
      '?locale=en&status=draft': 200,
    },
    enPublished: {
      '': 200,
      '?locale=fr': 403,
      '?locale=xx': 403,
      '?status=published': 200,
      '?status=bogus': 400,
      '?locale=en&status=draft': 200,
    },
  },
  frReader: {
    none: {
      '': 404,
      '?locale=fr': 404,
      '?locale=xx': 404,
      '?status=published': 404,
      '?status=bogus': 400,
      '?locale=en&status=draft': 404,
    },
    enDraft: {
      '': 403,
      '?locale=fr': 403,
      '?locale=xx': 403,
      '?status=published': 403,
      '?status=bogus': 400,
      '?locale=en&status=draft': 403,
    },
    enPublished: {
      '': 403,
      '?locale=fr': 403,
      '?locale=xx': 403,
      '?status=published': 403,
      '?status=bogus': 400,
      '?locale=en&status=draft': 403,
    },
  },
  noRead: {
    none: {
      '': 403,
      '?locale=fr': 403,
      '?locale=xx': 403,
      '?status=published': 403,
      '?status=bogus': 403,
      '?locale=en&status=draft': 403,
    },
    enDraft: {
      '': 403,
      '?locale=fr': 403,
      '?locale=xx': 403,
      '?status=published': 403,
      '?status=bogus': 403,
      '?locale=en&status=draft': 403,
    },
    enPublished: {
      '': 403,
      '?locale=fr': 403,
      '?locale=xx': 403,
      '?status=published': 403,
      '?status=bogus': 403,
      '?locale=en&status=draft': 403,
    },
  },
};

const USERS: User[] = ['creator', 'frCreator', 'reader', 'frReader', 'noRead'];
const STATES: State[] = ['none', 'enDraft', 'enPublished'];
const CASES = USERS.flatMap((user) =>
  STATES.flatMap((state) => QUERIES.map((query) => [user, state, query] as const))
);

type Role = NonNullable<SeedPlan['adminRoles']>[number];
type AdminUser = NonNullable<SeedPlan['adminUsers']>[number];

/** The role of a user and the user, seeded before the server starts. */
const createUser = (
  name: User,
  permissions: Array<{ action: string; locales?: string[] }>
): { role: Role; user: AdminUser } => {
  const code = `matrix-${name.toLowerCase()}`;
  const role: Role = {
    name: `matrix-${name}`,
    code,
    description: '',
    permissions: permissions.map(({ action, locales = ['en', 'fr'] }) => ({
      action: `plugin::content-manager.explorer.${action}`,
      subject: SINGLE_TYPE,
      properties: { fields: ['title'], locales },
    })),
  };

  const user: AdminUser = {
    firstname: name,
    lastname: 'Matrix',
    email: `matrix-${name.toLowerCase()}@test.com`,
    password: 'fooBar42',
    roles: [code],
  };

  return { role, user };
};

const MATRIX_USERS: Record<User, { role: Role; user: AdminUser }> = {
  creator: createUser('creator', [{ action: 'read' }, { action: 'create' }]),
  // Reads both locales, creates only in `fr`: the admin keeps its form and locale picker
  frCreator: createUser('frCreator', [{ action: 'read' }, { action: 'create', locales: ['fr'] }]),
  reader: createUser('reader', [{ action: 'read' }]),
  frReader: createUser('frReader', [{ action: 'read', locales: ['fr'] }]),
  noRead: createUser('noRead', [{ action: 'update' }]),
};

describe('CM API - single type find, every user, state and query', () => {
  let ctx: TestApp;
  const rq = {} as Record<User, Rq>;
  let currentState: State | null = null;

  const setState = async (state: State) => {
    if (state === currentState) {
      return;
    }

    await queryDb(ctx.server, SINGLE_TYPE, 'deleteMany', {});

    if (state !== 'none') {
      const entry = await documents<{ documentId: Data.DocumentID }>(
        ctx.server,
        SINGLE_TYPE,
        'create',
        { locale: 'en', data: { title: 'English' } }
      );

      if (state === 'enPublished') {
        await documents(ctx.server, SINGLE_TYPE, 'publish', {
          documentId: entry.documentId,
          locale: 'en',
        });
      }
    }

    currentState = state;
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-single-type-find-matrix',
      scaffold(app) {
        scaffoldContentType(app, singleType);
      },
      seed: {
        locales: [{ code: 'fr', name: 'French' }],
        adminRoles: USERS.map((user) => MATRIX_USERS[user].role),
        adminUsers: [SUPER_ADMIN, ...USERS.map((user) => MATRIX_USERS[user].user)],
      },
    });

    for (const user of USERS) {
      rq[user] = asRq(await createAdminClient(ctx.server, MATRIX_USERS[user].user));
    }
  });

  afterAll(stopAllServers);

  test.each(CASES)('%s, entry %s, query "%s"', async (user, state, query) => {
    await setState(state);

    const res = await rq[user]({ method: 'GET', url: `${URL}${query}` });

    expect(res.statusCode).toBe(EXPECTED[user][state][query]);
  });
});
