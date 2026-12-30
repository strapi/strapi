/**
 * What the Content API does for an end user, over REST and GraphQL, when a write is judged on the
 * data it leaves behind: a role's conditions on a create or an update (a refused write leaves the
 * entry as it was and announces nothing: no event, no webhook), a condition on the caller's own
 * profile, and `PUT /api/users/me/profile`, which is judged like `PUT /api/profiles/:id`. The
 * strategy is in `permissions-strategy`, the other writes in the rest of the `permissions-*` files.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import { createWebhookReceiver, type TestApp, type WebhookReceiver } from '../../../helpers';
import { bearer, PROFILE_UID } from '../utils/constants';
import {
  addWebhook,
  clearCreated,
  createdEvents,
  IN_MY_ORGANIZATION,
  OWN_PROFILE_NICKNAME_OK,
  permissionsKit,
  removeWebhook,
  setupPermissionsApp,
  TITLE_STARTS_OK,
  type WebhookDefinition,
} from '../utils/content-api-permissions';
import { until } from '../utils/content-api-request';
import { setRolePermissions } from '../utils/end-users-fixtures';
import { ARTICLE_UID, ORGANIZATION_UID } from '../utils/fixtures';
import { DEFAULT_AUTHENTICATED_PERMISSIONS, row, unconditioned } from '../utils/permissions';

let ctx: TestApp;

const { rq, data, reset, grant, createSignedInUser } = permissionsKit(() => ctx.server);

describe('end-users: the Content API rules, over REST', () => {
  beforeAll(async () => {
    ctx = await setupPermissionsApp({ name: 'permissions-judged-writes', graphql: true });
  });

  afterAll(stopAllServers);

  describe('writes are judged', () => {
    /**
     * Authenticated in this describe: articles are read, and created and updated only with a title
     * that starts with "ok", checked on the data the write leaves behind.
     */
    const ONLY_OK = [{ name: TITLE_STARTS_OK.name }];
    const GRANTS = [
      unconditioned(`${ARTICLE_UID}.find`, ARTICLE_UID),
      unconditioned(`${ARTICLE_UID}.findOne`, ARTICLE_UID),
      row(`${ARTICLE_UID}.create`, ARTICLE_UID, {}, ONLY_OK),
      row(`${ARTICLE_UID}.update`, ARTICLE_UID, {}, ONLY_OK),
    ];

    let a: { token: string; documentId: string };

    const articleCount = () => data.documents(ARTICLE_UID).count({});
    const storedTitle = async (documentId: string) =>
      (await data.documents(ARTICLE_UID).findOne({ documentId }))?.title;

    const post = (title: string) =>
      rq.post('/api/articles', { headers: bearer(a.token), body: { data: { title } } });

    // A real webhook for `entry.create`, to a receiver of this test: what the webhook runner sends
    const webhook: WebhookDefinition = {
      id: 'judged-writes',
      name: 'judged-writes',
      url: '',
      headers: {},
      events: ['entry.create'],
      isEnabled: true,
    };
    let receiver: WebhookReceiver;

    const titles = () =>
      receiver.calls.map((call) => (call.body as { entry?: { title?: string } }).entry?.title);

    /** The titles of the articles the server emitted `entry.create` for */
    const createdTitles = async () =>
      (await createdEvents(ctx.server, ARTICLE_UID)).map(({ title }) => title);

    // Delivery is queued after the commit, so "nothing was sent" is shown by a later create that
    // is let through: once its webhook has arrived, one that a refused create queued earlier
    // would (in practice, deliveries leave in the order they were queued) be here too
    let markers = 0;
    const settle = async () => {
      markers += 1;

      const title = `ok-settled-${markers}`;

      expect((await post(title)).statusCode).toBe(201);
      await until(() => titles().includes(title), { what: `the webhook of "${title}"` });

      return title;
    };

    beforeAll(async () => {
      await reset();
      await grant(...GRANTS);

      a = await createSignedInUser('judged-a@example.com');

      receiver = await createWebhookReceiver();
      await addWebhook(ctx.server, { ...webhook, url: receiver.url });
    });

    afterAll(async () => {
      await removeWebhook(ctx.server, webhook);
      await receiver.close();
    });

    beforeEach(async () => {
      receiver.calls.length = 0;
      await clearCreated(ctx.server);
    });

    it('refuses a create whose data the conditions do not match with 403, and writes nothing and emits no event', async () => {
      const before = await articleCount();

      const res = await post('nope');

      expect(res.statusCode).toBe(403);
      expect(res.body.error.message).toBe('This change is outside what your role allows.');
      expect(await articleCount()).toBe(before);

      // The event goes out after the commit, which the answer does not wait for: a create that is
      // let through is announced after it, and was announced alone
      const marker = await settle();

      expect(await createdTitles()).toEqual([marker]);
    });

    it('lets a create through when the data matches, and emits its event once committed', async () => {
      const res = await post('ok-1');

      expect(res.statusCode).toBe(201);
      expect(await storedTitle(res.body.data.documentId)).toBe('ok-1');

      // The event goes out after the commit, which the answer does not wait for
      await until(async () => (await createdTitles()).length > 0, { what: 'the create event' });
      expect(await createdTitles()).toEqual(['ok-1']);
    });

    it('sends no webhook for a refused create, and one for a create that goes through', async () => {
      expect((await post('nope')).statusCode).toBe(403);
      const marker = await settle();

      expect(titles()).toEqual([marker]);

      expect((await post('ok-webhook')).statusCode).toBe(201);
      await until(() => titles().includes('ok-webhook'), { what: 'the webhook of "ok-webhook"' });
      expect(
        receiver.calls.find(
          (call) => (call.body as { entry?: { title?: string } }).entry?.title === 'ok-webhook'
        )?.body
      ).toMatchObject({ event: 'entry.create' });
    });

    it('refuses a create through GraphQL with FORBIDDEN, and writes nothing and emits no event', async () => {
      const before = await articleCount();

      const refused = await rq.post('/graphql', {
        headers: bearer(a.token),
        body: { query: 'mutation { createArticle(data: { title: "nope" }) { documentId } }' },
      });

      expect(refused.body.errors[0].extensions.code).toBe('FORBIDDEN');
      expect(await articleCount()).toBe(before);

      const fine = await rq.post('/graphql', {
        headers: bearer(a.token),
        body: {
          query: 'mutation { createArticle(data: { title: "ok-gql" }) { documentId title } }',
        },
      });

      expect(fine.body.errors).toBeUndefined();
      expect(fine.body.data.createArticle.title).toBe('ok-gql');
      expect(await articleCount()).toBe(before + 1);

      // Only what was let through was announced
      await settle();
      expect(titles()).not.toContain('nope');
      expect(await createdTitles()).not.toContain('nope');
    });

    it('refuses an update that leaves data outside the conditions, over REST and GraphQL, and leaves the entry as it was', async () => {
      const { documentId } = (await post('ok-2')).body.data;

      const put = await rq.put(`/api/articles/${documentId}`, {
        headers: bearer(a.token),
        body: { data: { title: 'nope' } },
      });

      expect(put.statusCode).toBe(403);
      expect(await storedTitle(documentId)).toBe('ok-2');

      const gql = await rq.post('/graphql', {
        headers: bearer(a.token),
        body: {
          query: `mutation { updateArticle(documentId: "${documentId}", data: { title: "nope" }) { documentId } }`,
        },
      });

      expect(gql.body.errors[0].extensions.code).toBe('FORBIDDEN');
      expect(await storedTitle(documentId)).toBe('ok-2');

      const fine = await rq.put(`/api/articles/${documentId}`, {
        headers: bearer(a.token),
        body: { data: { title: 'ok-3' } },
      });

      expect(fine.statusCode).toBe(200);
      expect(await storedTitle(documentId)).toBe('ok-3');
    });
  });

  describe('a condition on the profile', () => {
    it("shows the user only the articles of their profile's organization", async () => {
      await reset();
      await grant(row(`${ARTICLE_UID}.find`, ARTICLE_UID, {}, [{ name: IN_MY_ORGANIZATION.name }]));

      const [acme, other] = await Promise.all(
        ['Acme', 'Other'].map((name) => data.documents(ORGANIZATION_UID).create({ data: { name } }))
      );
      const member = await createSignedInUser('profile-member@example.com');
      const loner = await createSignedInUser('profile-loner@example.com');

      const profile = await data
        .documents(PROFILE_UID)
        .findFirst({ filters: { user: { documentId: member.documentId } } });

      await data.documents(PROFILE_UID).update({
        documentId: profile.documentId,
        data: { organization: { connect: [{ documentId: acme.documentId }] } },
      });

      for (const [title, organization] of [
        ['acme article', acme],
        ['other article', other],
      ] as const) {
        await data.documents(ARTICLE_UID).create({
          data: { title, organization: { connect: [{ documentId: organization.documentId }] } },
          status: 'published',
        });
      }

      const mine = await rq.get('/api/articles', { headers: bearer(member.token) });

      expect(mine.statusCode).toBe(200);
      expect(mine.body.data.map((article: { title: string }) => article.title)).toEqual([
        'acme article',
      ]);

      // No organization on the profile: the condition is false, so nothing is shown
      const none = await rq.get('/api/articles', { headers: bearer(loner.token) });

      expect(none.statusCode).toBe(200);
      expect(none.body.data).toEqual([]);
    });
  });

  describe('PUT /api/users/me/profile is judged like PUT /api/profiles/:id', () => {
    it('refuses with 403 an update whose data the profile update condition does not match, and leaves the profile as it was', async () => {
      await reset();
      await setRolePermissions(ctx.server, 'authenticated', [
        ...DEFAULT_AUTHENTICATED_PERMISSIONS.filter(
          ({ action }) => action !== `${PROFILE_UID}.update`
        ),
        row(`${PROFILE_UID}.update`, PROFILE_UID, {}, [{ name: OWN_PROFILE_NICKNAME_OK.name }]),
      ] as never);

      const me = await createSignedInUser('judged-profile@example.com');
      const profile = await data
        .documents(PROFILE_UID)
        .findFirst({ filters: { user: { documentId: me.documentId } } });

      // Matches the condition as it is, so the update is the caller's to make
      await data
        .documents(PROFILE_UID)
        .update({ documentId: profile.documentId, data: { nickname: 'ok-1' } });

      const refused = await rq.put('/api/users/me/profile', {
        headers: bearer(me.token),
        body: { data: { nickname: 'nope' } },
      });

      expect(refused.statusCode).toBe(403);
      expect(refused.body.error.message).toBe('This change is outside what your role allows.');
      expect(
        (await data.documents(PROFILE_UID).findOne({ documentId: profile.documentId })).nickname
      ).toBe('ok-1');

      const fine = await rq.put('/api/users/me/profile', {
        headers: bearer(me.token),
        body: { data: { nickname: 'ok-2' } },
      });

      expect(fine.statusCode).toBe(200);
      expect(
        (await data.documents(PROFILE_UID).findOne({ documentId: profile.documentId })).nickname
      ).toBe('ok-2');
    });
  });
});
