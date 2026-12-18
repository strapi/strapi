'use strict';

/**
 * Changes a folder in the middle of a request: delete it right after the request validation found
 * it, or pause a folder move inside its transaction. Each action returns what it saw; the
 * assertions stay in the tests.
 */

const FOLDER_UID = 'plugin::upload.folder';

// A missed signal fails the request that waits for it instead of hanging it
const SIGNAL_TIMEOUT_MS = 15_000;

const createSignal = () => {
  let send;
  const sent = new Promise((resolve) => {
    send = resolve;
  });
  return { sent, send };
};

const waitSignal = async (signal, label) => {
  let timer;
  try {
    await Promise.race([
      signal.sent,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${label}`)),
          SIGNAL_TIMEOUT_MS
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

let folderDeletion = null;
let movePause = null;

module.exports = {
  actions: {
    /**
     * The first `exists` of the folder service that finds a folder deletes the folder `folderId`
     * through the admin API (`url`, admin `token`), as another admin would, before it returns.
     */
    deleteFolderOnceValidated({ strapi }, { folderId, url, token }) {
      const folderService = strapi.plugin('upload').service('folder');
      const state = { originalExists: folderService.exists, started: false, deleteRes: null };

      folderService.exists = async (...args) => {
        const exists = await state.originalExists.apply(folderService, args);
        if (exists === true && state.started === false) {
          state.started = true;
          const res = await fetch(`${url}/upload/actions/bulk-delete`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            body: JSON.stringify({ folderIds: [folderId] }),
          });
          state.deleteRes = { status: res.status, body: await res.text() };
        }
        return exists;
      };
      folderDeletion = state;
    },

    /** Restores the folder service. Returns the delete's response, `null` if none was sent. */
    stopDeletingFolder({ strapi }) {
      const state = folderDeletion;
      folderDeletion = null;
      if (state === null) {
        return { deleteRes: null };
      }
      strapi.plugin('upload').service('folder').exists = state.originalExists;
      return { deleteRes: state.deleteRes };
    },

    /**
     * The next folder move pauses inside its transaction, right after it looked up (and locked)
     * the destination and before it rewrites the parent link. `waitForMovePause` returns once it
     * is there, `resumeMove` lets it go on.
     */
    pauseMoveAfterDestinationLookup({ strapi }) {
      const { joinTable } = strapi.db.metadata.get(FOLDER_UID).attributes.parent;
      const state = {
        originalQueryBuilder: strapi.db.queryBuilder,
        paused: false,
        reached: createSignal(),
        resume: createSignal(),
      };

      strapi.db.queryBuilder = function queryBuilder(uid, ...args) {
        const qb = state.originalQueryBuilder.call(this, uid, ...args);
        if (uid !== joinTable.name) {
          return qb;
        }

        const originalDelete = qb.delete;
        const originalExecute = qb.execute;
        let isLinkDelete = false;
        qb.delete = (...deleteArgs) => {
          isLinkDelete = true;
          return originalDelete.apply(qb, deleteArgs);
        };
        qb.execute = async (...executeArgs) => {
          if (isLinkDelete === true && state.paused === false) {
            state.paused = true;
            state.reached.send();
            await waitSignal(state.resume, 'the test to resume the move');
          }
          return originalExecute.apply(qb, executeArgs);
        };
        return qb;
      };
      movePause = state;
    },

    async waitForMovePause() {
      await waitSignal(movePause.reached, 'the move to pause');
    },

    resumeMove() {
      movePause.resume.send();
    },

    /** Restores the query builder and lets a paused move go on. Returns whether a move paused. */
    stopPausingMoves({ strapi }) {
      const state = movePause;
      movePause = null;
      if (state === null) {
        return { paused: false };
      }
      strapi.db.queryBuilder = state.originalQueryBuilder;
      state.resume.send();
      // Releases a `waitForMovePause` still waiting for a move that never paused
      state.reached.send();
      return { paused: state.paused };
    },
  },
};
