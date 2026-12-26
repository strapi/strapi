'use strict';

/**
 * What the releases test did with the Strapi of its process, in the server:
 *
 * - a document middleware (set up by `setup`) that makes chosen publishes fail (thrown, or with a
 *   query failing in the database), chosen reads fail, and pauses a publish or a draft check;
 * - release action queries failing in the database on demand;
 * - signals, so a test can wait in the server for a point of a run and let it go on;
 * - the release and scheduling services, extra scheduling "nodes", the release migrations;
 * - event hub listeners.
 *
 * Each action returns what it saw; the assertions stay in the test.
 */

const ACTION_UID = 'plugin::content-releases.release-action';

const failures = {
  // Publishing one of these documents throws
  publish: new Set(),
  // Publishing one of these documents runs a query that fails in the database, inside the run's
  // transaction: Postgres aborts the transaction, SQLite and MySQL only fail the statement
  database: new Set(),
  // Reading one of these documents throws, so checking it before a run fails
  read: new Set(),
};

// documentId → name of the pause: the run stops there until the test lets it go
const publishPauses = new Map();
const draftCheckPauses = new Map();

// The next release action query of this kind fails in the database
const failNextActionQuery = { kind: null };

/* -------------------------------------------------------------------------------------------------
 * Signals: one side sends, the other waits (with a timeout instead of hanging on a lock wait)
 * -----------------------------------------------------------------------------------------------*/

const signals = new Map();

const getSignal = (name) => {
  if (!signals.has(name)) {
    let send;
    const sent = new Promise((resolve) => {
      send = resolve;
    });
    signals.set(name, { sent, send });
  }
  return signals.get(name);
};

const sendSignal = (name) => getSignal(name).send();

const waitSignal = (name, label = name, timeout = 15_000) =>
  Promise.race([
    getSignal(name).sent,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), timeout);
    }),
  ]);

/* -------------------------------------------------------------------------------------------------
 * Database failures
 * -----------------------------------------------------------------------------------------------*/

const failInDatabase = async (strapi) => {
  if (!strapi.db.inTransaction()) {
    throw new Error('failInDatabase is meant to run inside a transaction');
  }

  const { get } = await strapi.db.transaction();
  await strapi.db.connection.raw('SELECT * FROM table_that_does_not_exist').transacting(get());
};

// Predicates on the data of a write, by name (see `failNextFreezeWrite`)
const FREEZE_WRITES = {
  outcomeSkippedMissed: (data) => data?.outcome === 'skipped_missed',
  failureReason: (data) => Boolean(data?.failureReason),
};

let unsubscribeFreezeWriteFailure = null;
let freezeWritePending = false;

/* -------------------------------------------------------------------------------------------------
 * Events
 * -----------------------------------------------------------------------------------------------*/

// Errors as `{ name, message }`: what the tests read of them
const toJson = (value) =>
  value === undefined
    ? null
    : JSON.parse(
        JSON.stringify(value, (_, item) =>
          item instanceof Error ? { name: item.name, message: item.message } : item
        )
      );

let stopWatchingEvents = null;
let watchedEvents = [];

/* -------------------------------------------------------------------------------------------------
 * Lifecycle signals (one-shot)
 * -----------------------------------------------------------------------------------------------*/

let unsubscribeLifecycleSignal = null;

const scheduling = (strapi) => strapi.plugin('content-releases').service('scheduling');

/** A scheduling service of its own, as another node of a cluster has. */
const createSchedulingNode = (strapi) => {
  // The plugin module Strapi loaded: its services are factories. Node resolves the subpath through
  // the package exports, which the lint resolver doesn't read.
  // eslint-disable-next-line import/no-unresolved, node/no-missing-require
  const plugin = require('@strapi/content-releases/strapi-server');
  return plugin.services.scheduling({ strapi });
};

module.exports = {
  actions: {
    /** The document middleware and the release action lifecycles the test drives. */
    setup({ strapi }) {
      strapi.documents.use(async (ctx, next) => {
        const documentId = ctx.params?.documentId;

        if (ctx.action === 'publish' && publishPauses.has(documentId)) {
          const { reached, resumeOn, label } = publishPauses.get(documentId);
          publishPauses.delete(documentId);
          sendSignal(reached);
          await waitSignal(resumeOn, label);
        }

        if (ctx.action === 'publish' && failures.publish.has(documentId)) {
          throw new Error('Test-only publish failure');
        }

        if (ctx.action === 'publish' && failures.database.has(documentId)) {
          await failInDatabase(strapi);
        }

        if (ctx.action === 'findOne' && failures.read.has(documentId)) {
          throw new Error('Test-only read failure');
        }

        const draftCheckPause =
          ctx.action === 'findOne' && ctx.params?.populate
            ? draftCheckPauses.get(documentId)
            : undefined;
        if (draftCheckPause) {
          const result = await next();
          draftCheckPauses.delete(documentId);
          sendSignal(draftCheckPause.reached);
          await waitSignal(draftCheckPause.resumeOn, draftCheckPause.label);
          return result;
        }

        return next();
      });

      const failIfArmed = async (kind) => {
        if (failNextActionQuery.kind !== kind) {
          return;
        }

        failNextActionQuery.kind = null;
        await failInDatabase(strapi);
      };
      strapi.db.lifecycles.subscribe({
        models: [ACTION_UID],
        beforeFindMany: () => failIfArmed('findMany'),
        beforeUpdateMany: () => failIfArmed('updateMany'),
        beforeCount: () => failIfArmed('count'),
      });
    },

    /** `kind`: `publish`, `database` or `read` (see `failures`). */
    addFailure(_, { kind, documentId }) {
      failures[kind].add(documentId);
    },

    removeFailure(_, { kind, documentId }) {
      failures[kind].delete(documentId);
    },

    /** `kind`: `findMany`, `updateMany`, `count`, or `null` to disarm. */
    failNextActionQuery(_, { kind }) {
      failNextActionQuery.kind = kind;
    },

    /**
     * Publishing `documentId` sends the `reached` signal, then waits for `resumeOn`. With
     * `draftCheck`, the pause is after the full read of the draft (as a validity check does).
     */
    pause(_, { documentId, reached, resumeOn, label, draftCheck = false }) {
      (draftCheck ? draftCheckPauses : publishPauses).set(documentId, { reached, resumeOn, label });
    },

    removePauses(_, { documentId }) {
      publishPauses.delete(documentId);
      draftCheckPauses.delete(documentId);
    },

    sendSignal(_, { name }) {
      sendSignal(name);
    },

    async waitSignal(_, { name, label }) {
      await waitSignal(name, label);
    },

    resetSignals() {
      signals.clear();
    },

    /**
     * The first `lifecycle` event of `model` sends `send`, then waits for `resumeOn` when given:
     * a point inside the transaction that writes the model.
     */
    signalOnLifecycle({ strapi }, { model, lifecycle, send, resumeOn, label }) {
      let armed = true;
      unsubscribeLifecycleSignal?.();
      unsubscribeLifecycleSignal = strapi.db.lifecycles.subscribe({
        models: [model],
        async [lifecycle]() {
          if (armed) {
            armed = false;
            sendSignal(send);
            if (resumeOn) {
              await waitSignal(resumeOn, label);
            }
          }
        },
      });
    },

    stopLifecycleSignal() {
      unsubscribeLifecycleSignal?.();
      unsubscribeLifecycleSignal = null;
    },

    /**
     * The next write of `model` in `lifecycle` whose data matches `when` (a `FREEZE_WRITES`
     * name) fails in the database.
     */
    failNextFreezeWrite({ strapi }, { model, lifecycle, when }) {
      freezeWritePending = true;
      unsubscribeFreezeWriteFailure?.();
      unsubscribeFreezeWriteFailure = strapi.db.lifecycles.subscribe({
        models: [model],
        async [lifecycle](event) {
          if (freezeWritePending && FREEZE_WRITES[when](event.params.data)) {
            freezeWritePending = false;
            await failInDatabase(strapi);
          }
        },
      });
    },

    /** Stops failing freeze writes; returns whether the armed failure is still pending. */
    stopFailingFreezeWrites() {
      unsubscribeFreezeWriteFailure?.();
      unsubscribeFreezeWriteFailure = null;
      return freezeWritePending;
    },

    isFreezeWriteFailurePending() {
      return freezeWritePending;
    },

    watchEvents({ strapi }, { name }) {
      stopWatchingEvents?.();
      watchedEvents = [];
      stopWatchingEvents = strapi.eventHub.on(name, (payload) => {
        watchedEvents.push(toJson(payload));
      });
    },

    /** The payloads seen since `watchEvents`, oldest first. */
    watchedEvents() {
      return watchedEvents;
    },

    stopWatchingEvents() {
      stopWatchingEvents?.();
      stopWatchingEvents = null;
      return watchedEvents;
    },

    /** What the scheduler's task runs when the release date is reached */
    async runScheduled({ strapi }, { releaseId }) {
      return toJson(
        await strapi
          .plugin('content-releases')
          .service('release')
          .publish(releaseId, { trigger: 'scheduled' })
      );
    },

    async updateReleaseStatus({ strapi }, { releaseId }) {
      await strapi.plugin('content-releases').service('release').updateReleaseStatus(releaseId);
    },

    scheduledReleaseIds({ strapi }) {
      return [...scheduling(strapi).getAll().keys()];
    },

    async freezeOverdueReleases({ strapi }) {
      return toJson(await scheduling(strapi).freezeOverdueReleases());
    },

    removeCron({ strapi }, { name }) {
      strapi.cron.remove(name);
    },

    /** Two nodes, each with its own scheduling service, sweep at once. */
    async sweepWithTwoNodes({ strapi }) {
      const [firstNode, secondNode] = [createSchedulingNode(strapi), createSchedulingNode(strapi)];
      return toJson(
        await Promise.all([firstNode.freezeOverdueReleases(), secondNode.freezeOverdueReleases()])
      );
    },

    /** Two nodes boot at once, as bootstrap does: sweep, then sync. */
    async bootTwoNodes({ strapi }) {
      const boot = async () => {
        const node = createSchedulingNode(strapi);
        const now = new Date();
        await node.freezeOverdueReleases({ now });
        await node.syncFromDatabase({ now });
      };
      await Promise.all([boot(), boot()]);
    },

    /**
     * The release migrations (`addOutcomesToReleasedReleases`, `migrateReleaseConditionReleases`…)
     * run on the content types `afterSync` hook (content-releases `register`): call it as a boot
     * does, with the stored schema.
     */
    async runSyncMigrations({ strapi }) {
      const oldContentTypes = await strapi.store.get({
        type: 'strapi',
        name: 'content_types',
        key: 'schema',
      });
      await strapi.hook('strapi::content-types.afterSync').call({
        oldContentTypes,
        contentTypes: strapi.contentTypes,
      });
    },

    /** A method of a content releases service, for the calls the test makes outside a run. */
    async callService({ strapi }, { service, method, args = [] }) {
      return toJson(
        await strapi
          .plugin('content-releases')
          .service(service)
          [method](...args)
      );
    },
  },
};
