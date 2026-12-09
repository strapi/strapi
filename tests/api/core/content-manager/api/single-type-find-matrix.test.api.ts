import type { UID } from '@strapi/types';
import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';

/**
 * `GET /content-manager/single-types/:model` for every kind of user, entry state and query, with
 * the status each one answers.
 */
const SINGLE_TYPE: UID.SingleType = 'api::matrix-homepage.matrix-homepage';
const URL = `/content-manager/single-types/${SINGLE_TYPE}`;

const singleType = {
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

describe('CM API - single type find, every user, state and query', () => {
  const builder = createTestBuilder();
  let strapi: any;
  let utils: ReturnType<typeof createUtils>;
  const rq = {} as Record<User, any>;
  const roleIds: number[] = [];
  const userIds: number[] = [];
  let currentState: State | null = null;

  const createUser = async (
    name: User,
    permissions: Array<{ action: string; locales?: string[] }>
  ) => {
    const role = await utils.createRole({ name: `matrix-${name}`, description: '' });
    roleIds.push(role.id);

    await utils.assignPermissionsToRole(
      role.id,
      permissions.map(({ action, locales = ['en', 'fr'] }) => ({
        action: `plugin::content-manager.explorer.${action}`,
        subject: SINGLE_TYPE,
        properties: { fields: ['title'], locales },
      }))
    );

    const user = await utils.createUser({
      firstname: name,
      lastname: 'Matrix',
      email: `matrix-${name.toLowerCase()}@test.com`,
      password: 'fooBar42',
      roles: [role.id],
    });
    userIds.push(user.id);

    return createAuthRequest({ strapi, userInfo: { ...user, password: 'fooBar42' } });
  };

  const setState = async (state: State) => {
    if (state === currentState) {
      return;
    }

    await strapi.db.query(SINGLE_TYPE).deleteMany({});

    if (state !== 'none') {
      const entry = await strapi
        .documents(SINGLE_TYPE)
        .create({ locale: 'en', data: { title: 'English' } });

      if (state === 'enPublished') {
        await strapi.documents(SINGLE_TYPE).publish({ documentId: entry.documentId, locale: 'en' });
      }
    }

    currentState = state;
  };

  beforeAll(async () => {
    await builder.addContentTypes([singleType]).build();

    strapi = await createStrapiInstance();
    utils = createUtils(strapi);

    await strapi.plugin('i18n').service('locales').create({ code: 'fr', name: 'French' });

    rq.creator = await createUser('creator', [{ action: 'read' }, { action: 'create' }]);
    // Reads both locales, creates only in `fr`: the admin keeps its form and locale picker
    rq.frCreator = await createUser('frCreator', [
      { action: 'read' },
      { action: 'create', locales: ['fr'] },
    ]);
    rq.reader = await createUser('reader', [{ action: 'read' }]);
    rq.frReader = await createUser('frReader', [{ action: 'read', locales: ['fr'] }]);
    rq.noRead = await createUser('noRead', [{ action: 'update' }]);
  });

  afterAll(async () => {
    await strapi.db.query(SINGLE_TYPE).deleteMany({});
    await utils.deleteUsersById(userIds);
    await utils.deleteRolesById(roleIds);
    await strapi.destroy();
    await builder.cleanup();
  });

  test.each(CASES)('%s, entry %s, query "%s"', async (user, state, query) => {
    await setState(state);

    const res = await rq[user]({ method: 'GET', url: `${URL}${query}` });

    expect(res.statusCode).toBe(EXPECTED[user][state][query]);
  });
});
