import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import { describeIfFeature, requireServerFeature } from '@strapi/tests-shared/vitest';

import {
  createAdminClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type Method,
  type TestApp,
} from '../../helpers';

/**
 * Every action on a release should appear in Audit Logs following the payload
 * standard: {actor, origin, resource, details, outcome}, where the resource is the
 * release and the acting admin is recorded both as the user relation and as an actor
 * snapshot in the payload.
 *
 * A bulk request produces one entry per entry it added: skipped duplicates produce
 * nothing.
 *
 * Requests are issued by a dedicated admin rather than the default super admin, so that
 * asserting the recorded actor is discriminating: with a single admin in the database,
 * "some admin was recorded" holds for any implementation.
 *
 * Audit logs require the EE license, so the suite is skipped in CE.
 */

const PRODUCT_UID = 'api::product.product';

const actingAdmin = {
  email: 'releases-audit-actor@test.com',
  firstname: 'Releases',
  lastname: 'Actor',
  password: 'Password123',
  roles: ['strapi-super-admin'],
};

let ctx: TestApp;
const getServer = () => ctx?.server;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'releases-audit-logs',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'product',
        pluralName: 'products',
        displayName: 'Product',
        draftAndPublish: true,
        attributes: { name: { type: 'string' } },
      });
      scaffoldServerScript(app, path.join(__dirname, 'server/releases-audit-logs.js'));
    },
    seed: { adminUsers: [SUPER_ADMIN, actingAdmin] },
  });
});

afterAll(stopAllServers);

describeIfFeature('audit-logs', getServer, 'Releases in audit logs (api)', () => {
  let admin: Client;
  let actingAdminId: number;

  const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
    runInServer<T>(ctx.server, 'releases-audit-logs', action, args);

  // The old suite's request helper: `{ url, method, body }` in, `{ statusCode, body }` out.
  const rq = async ({
    url,
    method = 'GET',
    body,
  }: {
    url: string;
    method?: Method;
    body?: unknown;
  }) => {
    const res = await admin.request(url, { method, body });
    return { statusCode: res.status, body: res.body };
  };

  // What the stored actor snapshot of the acting admin has to look like
  const actingActor = () => ({
    type: 'admin-user',
    user: { id: actingAdminId, email: actingAdmin.email, name: 'Releases Actor' },
  });

  const sleep = (ms: number) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    });

  // The payload fields the tests read; the rest is compared whole with `toEqual`.
  type AuditPayload = Record<string, unknown> & {
    origin: string;
    resource: { type: string; id: number; name?: string };
    details: Record<string, unknown> & {
      changes: Record<string, { before: unknown; after: unknown }>;
      entry: { contentType: string; documentId: string; locale: string | null };
    };
  };

  type AuditLog = {
    action: string;
    payload: AuditPayload;
    user: { id: number } | null;
  };

  const findLogs = async (action: string) =>
    queryDb<AuditLog[]>(ctx.server, 'admin::audit-log', 'findMany', {
      where: { action },
      populate: ['user'],
      orderBy: { id: 'asc' },
    });

  // Audit rows are written from an event handler, so poll rather than assume the row
  // is already there when the request returns.
  const waitForLog = async (action: string, timeout = 2000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const [log] = await findLogs(action);
      if (log) return log;
      await sleep(50);
    }
    throw new Error(`Expected a ${action} audit log within ${timeout}ms`);
  };

  // Also catches a duplicate arriving late, which is what a per-entity emit would do.
  const expectExactlyOneLog = async (action: string) => {
    await waitForLog(action);
    await sleep(200);
    const logs = await findLogs(action);
    expect(logs).toHaveLength(1);
    return logs[0];
  };

  const expectNoLog = async (action: string) => {
    await sleep(300);
    expect(await findLogs(action)).toHaveLength(0);
  };

  const clearAuditLogs = async () => {
    await queryDb(ctx.server, 'admin::audit-log', 'deleteMany');
    // Drain a deferred write still in flight so it can't leak into the next test.
    await sleep(100);
    await queryDb(ctx.server, 'admin::audit-log', 'deleteMany');
  };

  const createRelease = async (body: Record<string, unknown>) => {
    const res = await rq({ url: '/content-releases/', method: 'POST', body });
    expect(res.statusCode).toBe(201);
    return res.body.data;
  };

  const createEntry = async (name: string) => {
    const res = await rq({
      url: `/content-manager/collection-types/${PRODUCT_UID}`,
      method: 'POST',
      body: { name },
    });
    expect(res.statusCode).toBe(201);
    return res.body.data;
  };

  // Sent with a locale, like the Content Manager does: Product isn't localized, so none is kept
  const releaseAction = (documentId: string, type = 'publish') => ({
    type,
    contentType: PRODUCT_UID,
    entryDocumentId: documentId,
    locale: 'en',
  });

  const inFuture = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

  /**
   * Runs a release's scheduled job now. The job is registered when the release is
   * scheduled; firing it directly keeps these tests off the clock.
   */
  const runScheduledJob = async (releaseId: number) => {
    const { found } = await run<{ found: boolean }>('invokeCronJob', {
      name: `publishRelease_${releaseId}`,
    });
    expect(found).toBe(true);
  };

  beforeAll(async () => {
    await requireServerFeature(ctx.server, 'cms-content-releases');

    // A second admin performs the requests, so the actor assertions fail if the recorded
    // user is anyone else — including the default super admin.
    actingAdminId = ctx.seeded.adminUsers.find(({ email }) => email === actingAdmin.email)!.id;
    admin = await createAdminClient(ctx.server, actingAdmin);

    // Removes the overdue releases sweep, and makes the publishes of chosen documents fail
    await run('setup');
  });

  beforeEach(async () => {
    // Releases are capped per license (3 pending by default), so each test starts
    // from an empty slate rather than accumulating them
    await queryDb(ctx.server, 'plugin::content-releases.release-action', 'deleteMany');
    await queryDb(ctx.server, 'plugin::content-releases.release', 'deleteMany');
    await clearAuditLogs();
    await run('clearPublishFailures');
  });

  describe('release', () => {
    it('records the creation with the actor snapshot and the release as resource', async () => {
      const release = await createRelease({ name: 'Audited create', timezone: 'Europe/Paris' });

      const log = await expectExactlyOneLog('release.create');
      expect(log.payload).toEqual({
        action: 'release.create',
        date: expect.any(String),
        actor: actingActor(),
        origin: 'admin-panel',
        resource: { type: 'release', id: release.id, name: 'Audited create' },
        details: { isScheduled: false, releaseCondition: 'all_or_nothing' },
      });
      // The admin who made the request, not merely some admin
      expect(log.user?.id).toBe(actingAdminId);
    });

    it('records a name change with its previous value', async () => {
      const release = await createRelease({ name: 'Before rename', timezone: 'Europe/Paris' });
      await clearAuditLogs();

      const res = await rq({
        url: `/content-releases/${release.id}`,
        method: 'PUT',
        body: { name: 'After rename', timezone: 'Europe/Paris' },
      });
      expect(res.statusCode).toBe(200);

      const log = await expectExactlyOneLog('release.update');
      expect(log.payload.resource).toEqual({
        type: 'release',
        id: release.id,
        name: 'After rename',
      });
      expect(log.payload.details.changes).toEqual({
        name: { before: 'Before rename', after: 'After rename' },
      });
    });

    it('records a release condition change on its own', async () => {
      const release = await createRelease({ name: 'Condition change', timezone: 'Europe/Paris' });
      await clearAuditLogs();

      const res = await rq({
        url: `/content-releases/${release.id}`,
        method: 'PUT',
        body: {
          name: 'Condition change',
          timezone: 'Europe/Paris',
          releaseCondition: 'allow_partial',
        },
      });
      expect(res.statusCode).toBe(200);

      const log = await expectExactlyOneLog('release.update');
      expect(log.payload.details.changes).toEqual({
        releaseCondition: { before: 'all_or_nothing', after: 'allow_partial' },
      });
    });

    it('reports which fields an edit changed', async () => {
      const release = await createRelease({ name: 'Which fields', timezone: 'Europe/Paris' });
      const scheduledAt = inFuture(60);

      // Scheduling it, then resending the same values, then moving the date
      await rq({
        url: `/content-releases/${release.id}`,
        method: 'PUT',
        body: { name: 'Which fields', timezone: 'Europe/Paris', scheduledAt },
      });
      await rq({
        url: `/content-releases/${release.id}`,
        method: 'PUT',
        body: { name: 'Which fields', timezone: 'Europe/Paris', scheduledAt },
      });
      await rq({
        url: `/content-releases/${release.id}`,
        method: 'PUT',
        body: { name: 'Renamed too', timezone: 'America/New_York', scheduledAt },
      });

      await sleep(400);
      const logs = await findLogs('release.update');

      // JSON/JSONB objects do not preserve insertion order, so compare the field set.
      expect(
        // Sorted: Postgres stores the payload as jsonb, which reorders its keys
        logs.map((log: { payload: { details: { changes: object } } }) =>
          Object.keys(log.payload.details.changes).sort()
        )
      ).toEqual([
        ['isScheduled', 'scheduledAt'],
        // Resending the same values produces no entry
        ['name', 'timezone'],
      ]);
    });

    it('records scheduling as an edit carrying the date change', async () => {
      const release = await createRelease({ name: 'To schedule', timezone: 'Europe/Paris' });
      await clearAuditLogs();

      const res = await rq({
        url: `/content-releases/${release.id}`,
        method: 'PUT',
        body: { name: 'To schedule', timezone: 'Europe/Paris', scheduledAt: inFuture(60) },
      });
      expect(res.statusCode).toBe(200);

      const log = await expectExactlyOneLog('release.update');
      expect(log.payload.details.changes.scheduledAt.before).toBeNull();
      expect(log.payload.details.changes.scheduledAt.after).toBeTruthy();
      expect(log.payload.details.changes.isScheduled).toEqual({ before: false, after: true });
    });

    it('records unscheduling as an edit clearing the date', async () => {
      const release = await createRelease({
        name: 'To unschedule',
        timezone: 'Europe/Paris',
        scheduledAt: inFuture(60),
      });
      await clearAuditLogs();

      const res = await rq({
        url: `/content-releases/${release.id}`,
        method: 'PUT',
        body: { name: 'To unschedule', timezone: 'Europe/Paris', scheduledAt: null },
      });
      expect(res.statusCode).toBe(200);

      const log = await expectExactlyOneLog('release.update');
      expect(log.payload.details.changes.scheduledAt.before).toBeTruthy();
      expect(log.payload.details.changes.scheduledAt.after).toBeNull();
      expect(log.payload.details.changes.isScheduled).toEqual({ before: true, after: false });
    });

    it('records a deletion as one entry, whatever it holds', async () => {
      const release = await createRelease({ name: 'To delete', timezone: 'Europe/Paris' });
      const first = await createEntry('delete-me-1');
      const second = await createEntry('delete-me-2');

      await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(first.documentId),
      });
      await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(second.documentId),
      });
      await clearAuditLogs();

      const res = await rq({ url: `/content-releases/${release.id}`, method: 'DELETE' });
      expect(res.statusCode).toBe(200);

      const log = await expectExactlyOneLog('release.delete');
      expect(log.payload.resource).toEqual({
        type: 'release',
        id: release.id,
        name: 'To delete',
      });
      // The two actions were removed along with the release, without their own entries
      await expectNoLog('release.entry.remove');
    });

    it('records the trigger as a success with the entry counts', async () => {
      const release = await createRelease({ name: 'To publish', timezone: 'Europe/Paris' });
      const entry = await createEntry('publish-me');

      await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(entry.documentId),
      });
      await clearAuditLogs();

      const res = await rq({ url: `/content-releases/${release.id}/publish`, method: 'POST' });
      expect(res.statusCode).toBe(200);

      const log = await expectExactlyOneLog('release.trigger');
      expect(log.payload).toMatchObject({
        outcome: 'success',
        origin: 'admin-panel',
        resource: { type: 'release', id: release.id, name: 'To publish' },
      });
      // Counts alone: the per-entry detail lives on the entry.publish entries the
      // release produced
      expect(log.payload.details).toEqual({ published: 1, unpublished: 0, failed: 0 });
    });

    it('records a failed trigger with only the error name', async () => {
      const release = await createRelease({ name: 'Fails to publish', timezone: 'Europe/Paris' });
      const entry = await createEntry('fails-to-publish');
      await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(entry.documentId),
      });
      await run('failPublish', { documentId: entry.documentId });
      await clearAuditLogs();

      // The only entry fails to publish, so the run fails inside the publish service
      const res = await rq({ url: `/content-releases/${release.id}/publish`, method: 'POST' });
      expect(res.statusCode).toBe(400);

      const log = await expectExactlyOneLog('release.trigger');
      expect(log.payload).toMatchObject({
        outcome: 'failure',
        origin: 'admin-panel',
        actor: actingActor(),
        resource: { type: 'release', id: release.id, name: 'Fails to publish' },
      });
      // The error's name and nothing else from it: no message, no driver properties, and no
      // entry counts, since a failed run released nothing
      expect(log.payload.details).toEqual({ reason: 'ValidationError' });
      expect(log.user?.id).toBe(actingAdminId);
    });

    it('records an allow_partial run that left an entry out as partial, with what it released', async () => {
      const release = await createRelease({
        name: 'Partly published',
        timezone: 'Europe/Paris',
        releaseCondition: 'allow_partial',
      });
      const published = await createEntry('goes-out');
      const failing = await createEntry('left-out');
      for (const entry of [published, failing]) {
        await rq({
          url: `/content-releases/${release.id}/actions`,
          method: 'POST',
          body: releaseAction(entry.documentId),
        });
      }
      await run('failPublish', { documentId: failing.documentId });
      await clearAuditLogs();

      const res = await rq({ url: `/content-releases/${release.id}/publish`, method: 'POST' });
      expect(res.statusCode).toBe(200);
      expect(res.body.data.status).toBe('partial');

      const log = await expectExactlyOneLog('release.trigger');
      expect(log.payload).toMatchObject({
        outcome: 'partial',
        resource: { type: 'release', id: release.id, name: 'Partly published' },
      });
      // What the run released, not every entry of the release
      expect(log.payload.details).toEqual({ published: 1, unpublished: 0, failed: 1 });
    });

    it('records nothing for a publish attempt on an already published release', async () => {
      const release = await createRelease({ name: 'Published twice', timezone: 'Europe/Paris' });
      const entry = await createEntry('publish-twice');
      await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(entry.documentId),
      });
      const first = await rq({ url: `/content-releases/${release.id}/publish`, method: 'POST' });
      expect(first.statusCode).toBe(200);
      await waitForLog('release.trigger');
      await clearAuditLogs();

      // The attempt never starts a run: not a failed publish
      const second = await rq({ url: `/content-releases/${release.id}/publish`, method: 'POST' });
      expect(second.statusCode).toBe(400);
      await expectNoLog('release.trigger');
    });

    it('records nothing when writing what the run did fails, which rolls the run back', async () => {
      const release = await createRelease({ name: 'Rolled back', timezone: 'Europe/Paris' });
      const entry = await createEntry('rolled-back');
      await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(entry.documentId),
      });
      await clearAuditLogs();
      // The run records its entries' outcomes: failing that write loses the whole run
      await run('failNextActionQuery', {
        lifecycle: 'beforeUpdateMany',
        message: 'Test-only write failure',
      });

      try {
        const res = await rq({ url: `/content-releases/${release.id}/publish`, method: 'POST' });
        expect(res.statusCode).toBe(500);
      } finally {
        await run('stopFailingActionQueries');
      }

      await expectNoLog('release.trigger');
      expect(
        await queryDb(ctx.server, 'plugin::content-releases.release', 'findOne', {
          where: { id: release.id },
        })
      ).toMatchObject({ releasedAt: null });
    });

    it('records nothing for a publish of a release that never existed', async () => {
      // Any admin can request arbitrary ids; recording those attempts would let them
      // fill the log with junk rows
      const res = await rq({ url: '/content-releases/999999/publish', method: 'POST' });
      expect(res.statusCode).toBe(404);

      await expectNoLog('release.trigger');
    });

    it('registers a job when a release is scheduled', async () => {
      // The tests below fire that job directly, so this is what proves scheduling
      // wires it up at all
      const release = await createRelease({
        name: 'Scheduled job',
        timezone: 'Europe/Paris',
        scheduledAt: inFuture(60),
      });

      expect(await run('hasCronJob', { name: `publishRelease_${release.id}` })).toBe(true);
    });

    it('records a publish run by the scheduler, with a system actor and no user', async () => {
      const release = await createRelease({ name: 'Scheduled', timezone: 'Europe/Paris' });
      const entry = await createEntry('scheduled-entry');

      await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(entry.documentId),
      });

      const res = await rq({
        url: `/content-releases/${release.id}`,
        method: 'PUT',
        body: { name: 'Scheduled', timezone: 'Europe/Paris', scheduledAt: inFuture(60) },
      });
      expect(res.statusCode).toBe(200);

      // Who scheduled it is recorded here, which is what makes the userless publish
      // entry below traceable back to a person.
      const scheduleLog = await waitForLog('release.update');
      expect(scheduleLog.user?.id).toBe(actingAdminId);
      expect(scheduleLog.payload.details.changes.scheduledAt.after).toBeTruthy();

      await runScheduledJob(release.id);

      const publishedRelease = await queryDb<{ releasedAt: string | null }>(
        ctx.server,
        'plugin::content-releases.release',
        'findOne',
        { where: { id: release.id } }
      );
      expect(publishedRelease.releasedAt).toBeTruthy();

      const log = await waitForLog('release.trigger');
      expect(log.user).toBeNull();
      expect(log.payload).toMatchObject({
        actor: { type: 'system' },
        origin: 'scheduler',
        outcome: 'success',
        resource: { type: 'release', id: release.id, name: 'Scheduled' },
        details: { published: 1, unpublished: 0, failed: 0 },
      });

      // The publish ran in a system execution context, so the per-entry legacy
      // events it fired are recorded too, with no user. Their rows land on their own, after the
      // trigger's: wait for them too.
      let entryLog: AuditLog | undefined;
      await vi.waitFor(
        async () => {
          entryLog = (await findLogs('entry.publish')).find(
            (entry) => entry.payload.origin === 'scheduler'
          );
          expect(entryLog).toBeDefined();
        },
        { timeout: 2000, interval: 50 }
      );
      expect(entryLog?.user).toBeNull();
    });

    it('records a failed scheduled publish with a system actor', async () => {
      const release = await createRelease({
        name: 'Scheduled to fail',
        timezone: 'Europe/Paris',
        scheduledAt: inFuture(60),
      });
      const entry = await createEntry('scheduled-to-fail');
      await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(entry.documentId),
      });
      // The only entry fails to publish, so the run fails inside the publish service
      await run('failPublish', { documentId: entry.documentId });
      await clearAuditLogs();

      await expect(runScheduledJob(release.id)).rejects.toThrow();

      const log = await waitForLog('release.trigger');
      expect(log.user).toBeNull();
      expect(log.payload).toMatchObject({
        actor: { type: 'system' },
        origin: 'scheduler',
        outcome: 'failure',
        resource: { type: 'release', id: release.id, name: 'Scheduled to fail' },
      });
      expect(log.payload.details).toEqual({ reason: 'ValidationError' });
    });

    it('records a release that missed its schedule as a failure attributed to the scheduler', async () => {
      const release = await createRelease({
        name: 'Missed its schedule',
        timezone: 'Europe/Paris',
        scheduledAt: inFuture(60),
      });
      const entry = await createEntry('missed-its-schedule');
      await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(entry.documentId),
      });
      await queryDb(ctx.server, 'plugin::content-releases.release', 'update', {
        where: { id: release.id },
        data: { scheduledAt: new Date(Date.now() - 10 * 60_000) },
      });
      await clearAuditLogs();

      await run('freezeOverdueReleases');

      const log = await expectExactlyOneLog('release.trigger');
      expect(log.user).toBeNull();
      expect(log.payload).toMatchObject({
        actor: { type: 'system' },
        origin: 'scheduler',
        outcome: 'failure',
        resource: { type: 'release', id: release.id, name: 'Missed its schedule' },
      });
      expect(log.payload.details).toEqual({ reason: 'MissedSchedule' });
    });

    it('records an empty release that missed its schedule as a success, like its run', async () => {
      const release = await createRelease({
        name: 'Empty and missed',
        timezone: 'Europe/Paris',
        scheduledAt: inFuture(60),
      });
      await queryDb(ctx.server, 'plugin::content-releases.release', 'update', {
        where: { id: release.id },
        data: { scheduledAt: new Date(Date.now() - 10 * 60_000) },
      });
      await clearAuditLogs();

      await run('freezeOverdueReleases');

      const log = await expectExactlyOneLog('release.trigger');
      expect(log.user).toBeNull();
      expect(log.payload).toMatchObject({
        actor: { type: 'system' },
        origin: 'scheduler',
        outcome: 'success',
        resource: { type: 'release', id: release.id, name: 'Empty and missed' },
      });
    });

    it('records nothing when it freezes a release that failed before the upgrade', async () => {
      const release = await createRelease({ name: 'Failed before', timezone: 'Europe/Paris' });
      await queryDb(ctx.server, 'plugin::content-releases.release', 'update', {
        where: { id: release.id },
        data: { status: 'failed', scheduledAt: new Date(Date.now() - 10 * 60_000) },
      });
      await clearAuditLogs();

      await run('freezeOverdueReleases');

      expect(
        await queryDb(ctx.server, 'plugin::content-releases.release', 'findOne', {
          where: { id: release.id },
        })
      ).toMatchObject({ status: 'failed', failureReason: 'failed_before_upgrade' });

      await expectNoLog('release.trigger');
    });

    it('reports the resource id as a number in every event', async () => {
      // Ids read off ctx.params are strings, which would make the field impossible to
      // filter on consistently.
      const release = await createRelease({ name: 'Consistent ids', timezone: 'Europe/Paris' });
      const entry = await createEntry('consistent-ids');

      const created = await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(entry.documentId),
      });
      const actionId = created.body.data.id;

      await rq({
        url: `/content-releases/${release.id}/actions/${actionId}`,
        method: 'PUT',
        body: { type: 'unpublish' },
      });
      await rq({ url: `/content-releases/${release.id}/publish`, method: 'POST' });

      await sleep(400);
      const logs = await queryDb<AuditLog[]>(ctx.server, 'admin::audit-log', 'findMany', {});
      const releaseLogs = logs.filter((log: { action: string }) =>
        log.action.startsWith('release')
      );

      expect(releaseLogs.length).toBeGreaterThan(0);
      for (const log of releaseLogs) {
        expect(typeof log.payload.resource.id).toBe('number');
      }
    });
  });

  describe('entries on a release', () => {
    it('records an entry being added, with the release as resource', async () => {
      const release = await createRelease({ name: 'Add entry', timezone: 'Europe/Paris' });
      const entry = await createEntry('added-entry');
      await clearAuditLogs();

      const res = await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(entry.documentId),
      });
      expect(res.statusCode).toBe(201);
      // The audit data never reaches the response: release stays { id }, as always
      expect(res.body.data.release).toEqual({ id: release.id });

      const log = await expectExactlyOneLog('release.entry.add');
      expect(log.payload).toMatchObject({
        resource: { type: 'release', id: release.id, name: 'Add entry' },
        details: {
          actionType: 'publish',
          entry: { contentType: PRODUCT_UID, documentId: entry.documentId, locale: null },
        },
      });
    });

    it('records one entry per entry added in bulk', async () => {
      const release = await createRelease({ name: 'Bulk add', timezone: 'Europe/Paris' });
      const entries = await Promise.all([
        createEntry('bulk-1'),
        createEntry('bulk-2'),
        createEntry('bulk-3'),
      ]);
      await clearAuditLogs();

      const res = await rq({
        url: `/content-releases/${release.id}/actions/bulk`,
        method: 'POST',
        body: entries.map((entry) => releaseAction(entry.documentId)),
      });
      expect(res.statusCode).toBe(201);

      await waitForLog('release.entry.add');
      await sleep(300);
      const logs = await findLogs('release.entry.add');

      expect(logs).toHaveLength(3);
      expect(logs.map((log) => log.payload.details.entry.documentId).sort()).toEqual(
        entries.map((entry) => entry.documentId).sort()
      );
    });

    it('records only the entries that were really added', async () => {
      const release = await createRelease({ name: 'Bulk partial', timezone: 'Europe/Paris' });
      const [already, fresh] = await Promise.all([
        createEntry('partial-already'),
        createEntry('partial-fresh'),
      ]);

      await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(already.documentId),
      });
      await clearAuditLogs();

      const res = await rq({
        url: `/content-releases/${release.id}/actions/bulk`,
        method: 'POST',
        body: [releaseAction(already.documentId), releaseAction(fresh.documentId)],
      });
      expect(res.statusCode).toBe(201);

      const log = await expectExactlyOneLog('release.entry.add');
      expect(log.payload.details.entry.documentId).toBe(fresh.documentId);
    });

    it('records nothing when every entry was already on the release', async () => {
      const release = await createRelease({ name: 'Bulk nothing new', timezone: 'Europe/Paris' });
      const entry = await createEntry('nothing-new');

      await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(entry.documentId),
      });
      await clearAuditLogs();

      const res = await rq({
        url: `/content-releases/${release.id}/actions/bulk`,
        method: 'POST',
        body: [releaseAction(entry.documentId)],
      });
      expect(res.statusCode).toBe(201);

      await expectNoLog('release.entry.add');
    });

    it('records nothing when an edit changes nothing', async () => {
      const release = await createRelease({ name: 'No-op edit', timezone: 'Europe/Paris' });
      const entry = await createEntry('noop-entry');

      const created = await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(entry.documentId, 'publish'),
      });
      const actionId = created.body.data.id;
      await clearAuditLogs();

      // Resending the current state: same release values, same action type
      await rq({
        url: `/content-releases/${release.id}`,
        method: 'PUT',
        body: { name: 'No-op edit', timezone: 'Europe/Paris' },
      });
      await rq({
        url: `/content-releases/${release.id}/actions/${actionId}`,
        method: 'PUT',
        body: { type: 'publish' },
      });

      await expectNoLog('release.update');
      expect(await findLogs('release.entry.update')).toHaveLength(0);
    });

    it('records an entry switched between publish and unpublish', async () => {
      const release = await createRelease({ name: 'Switch entry', timezone: 'Europe/Paris' });
      const entry = await createEntry('switch-me');

      const created = await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(entry.documentId, 'publish'),
      });
      const actionId = created.body.data.id;
      await clearAuditLogs();

      const res = await rq({
        url: `/content-releases/${release.id}/actions/${actionId}`,
        method: 'PUT',
        body: { type: 'unpublish' },
      });
      expect(res.statusCode).toBe(200);
      // The audit data never reaches the response: no release relation, as always
      expect(res.body.data.release).toBeUndefined();

      const log = await expectExactlyOneLog('release.entry.update');
      expect(log.payload.details).toMatchObject({
        actionType: { before: 'publish', after: 'unpublish' },
        entry: { documentId: entry.documentId },
      });
    });

    it('ignores fields the action update contract does not allow', async () => {
      const release = await createRelease({ name: 'Contract entry', timezone: 'Europe/Paris' });
      const [original, smuggled] = await Promise.all([
        createEntry('contract-original'),
        createEntry('contract-smuggled'),
      ]);
      const created = await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(original.documentId),
      });
      const actionId = created.body.data.id;
      await clearAuditLogs();

      // The PUT edits only the type; a smuggled entry id must not retarget the action
      const res = await rq({
        url: `/content-releases/${release.id}/actions/${actionId}`,
        method: 'PUT',
        body: { type: 'unpublish', entryDocumentId: smuggled.documentId },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body.data.entryDocumentId).toBe(original.documentId);

      const log = await expectExactlyOneLog('release.entry.update');
      expect(log.payload.details.entry.documentId).toBe(original.documentId);
    });

    it('records an entry being removed', async () => {
      const release = await createRelease({ name: 'Remove entry', timezone: 'Europe/Paris' });
      const entry = await createEntry('remove-me');

      const created = await rq({
        url: `/content-releases/${release.id}/actions`,
        method: 'POST',
        body: releaseAction(entry.documentId),
      });
      const actionId = created.body.data.id;
      await clearAuditLogs();

      const res = await rq({
        url: `/content-releases/${release.id}/actions/${actionId}`,
        method: 'DELETE',
      });
      expect(res.statusCode).toBe(200);
      // The audit data never reaches the response: no release relation, as always
      expect(res.body.data.release).toBeUndefined();

      const log = await expectExactlyOneLog('release.entry.remove');
      expect(log.payload).toMatchObject({
        resource: { type: 'release', id: release.id, name: 'Remove entry' },
      });
      // The entry alone identifies what was removed
      expect(log.payload.details).toEqual({
        entry: { contentType: PRODUCT_UID, documentId: entry.documentId, locale: null },
      });
    });
  });

  describe('release from skipped entries', () => {
    // A partial release whose `left-out` entry was skipped; the logs of the run are cleared
    const createPartialRelease = async () => {
      const release = await createRelease({
        name: 'Partly published',
        timezone: 'Europe/Paris',
        releaseCondition: 'allow_partial',
      });
      const published = await createEntry('goes-out');
      const skipped = await createEntry('left-out');
      for (const entry of [published, skipped]) {
        await rq({
          url: `/content-releases/${release.id}/actions`,
          method: 'POST',
          body: releaseAction(entry.documentId),
        });
      }
      await run('failPublish', { documentId: skipped.documentId });
      const res = await rq({ url: `/content-releases/${release.id}/publish`, method: 'POST' });
      expect(res.body.data.status).toBe('partial');
      await run('stopFailingPublish', { documentId: skipped.documentId });
      await waitForLog('release.trigger');
      await clearAuditLogs();

      return { release, skipped };
    };

    const createFromSkippedEntries = (releaseId: number) =>
      rq({
        url: `/content-releases/${releaseId}/create-from-skipped-entries`,
        method: 'POST',
        body: { name: 'Second try', scheduledAt: null },
      });

    it('records the new release and each entry it carries over', async () => {
      const { skipped, release } = await createPartialRelease();

      const res = await createFromSkippedEntries(release.id);
      expect(res.statusCode).toBe(201);
      const newRelease = res.body.data;

      const createLog = await expectExactlyOneLog('release.create');
      expect(createLog.payload.resource).toEqual({
        type: 'release',
        id: newRelease.id,
        name: 'Second try',
      });
      const addLog = await expectExactlyOneLog('release.entry.add');
      expect(addLog.payload).toMatchObject({
        resource: { type: 'release', id: newRelease.id, name: 'Second try' },
        details: {
          actionType: 'publish',
          entry: { contentType: PRODUCT_UID, documentId: skipped.documentId, locale: null },
        },
      });
    });

    it('records nothing when the new release is rolled back', async () => {
      const { release } = await createPartialRelease();
      // The status update counts the new release's actions: failing it rolls everything back
      await run('failNextActionQuery', {
        lifecycle: 'beforeCount',
        message: 'Test-only count failure',
      });

      try {
        const res = await createFromSkippedEntries(release.id);
        expect(res.statusCode).toBe(500);
      } finally {
        await run('stopFailingActionQueries');
      }

      await expectNoLog('release.create');
      await expectNoLog('release.entry.add');
      expect(
        await queryDb(ctx.server, 'plugin::content-releases.release', 'count', {
          where: { name: 'Second try' },
        })
      ).toBe(0);
    });
  });

  describe('release settings', () => {
    it('records a settings change with its previous value', async () => {
      const res = await rq({
        url: '/content-releases/settings',
        method: 'PUT',
        body: { defaultTimezone: 'Europe/Paris' },
      });
      expect(res.statusCode).toBe(200);

      const log = await expectExactlyOneLog('release.settings.update');
      expect(log.payload).toEqual({
        action: 'release.settings.update',
        date: expect.any(String),
        actor: actingActor(),
        origin: 'admin-panel',
        resource: { type: 'release' },
        details: { changes: { defaultTimezone: { before: null, after: 'Europe/Paris' } } },
      });
      expect(log.user?.id).toBe(actingAdminId);
    });

    it('records nothing when the settings do not change', async () => {
      await rq({
        url: '/content-releases/settings',
        method: 'PUT',
        body: { defaultTimezone: 'Europe/Madrid' },
      });
      await clearAuditLogs();

      const res = await rq({
        url: '/content-releases/settings',
        method: 'PUT',
        body: { defaultTimezone: 'Europe/Madrid' },
      });
      expect(res.statusCode).toBe(200);

      await expectNoLog('release.settings.update');
    });
  });
});
