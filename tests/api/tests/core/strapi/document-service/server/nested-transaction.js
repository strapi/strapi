'use strict';

/**
 * What the nested transaction test did with the Strapi of its process: a lifecycle that makes the
 * creation of a version fail on demand, and document service writes in an outer
 * `strapi.db.transaction` whose caller catches their error. Each action returns what it saw.
 */

const ARTICLE_UID = 'api::nested-trx-article.nested-trx-article';

// Which version creation fails: publish creates a published version, discardDraft a draft
let failCreateOf;

/** Runs `run` while the creation of `version` fails. */
const withFailingCreateOf = async (version, run) => {
  failCreateOf = version;
  try {
    await run();
  } finally {
    failCreateOf = undefined;
  }
};

module.exports = {
  actions: {
    subscribeFailingCreate({ strapi }) {
      strapi.db.lifecycles.subscribe({
        models: [ARTICLE_UID],
        beforeCreate(event) {
          const published = event.params.data.publishedAt != null;
          if (failCreateOf === 'published' && published === true) {
            throw new Error('Failed to create the published version');
          }
          if (failCreateOf === 'draft' && published === false) {
            throw new Error('Failed to create the draft version');
          }
        },
      });
    },

    /** Publish in an outer transaction that catches its error: returns the error. */
    async publishInTransaction({ strapi, serializeError }, { documentId, failCreateOf: version }) {
      let publishError;
      await withFailingCreateOf(version, () =>
        strapi.db.transaction(async () => {
          try {
            await strapi.documents(ARTICLE_UID).publish({ documentId });
          } catch (error) {
            publishError = error;
          }
        })
      );

      return { publishError: publishError === undefined ? null : serializeError(publishError) };
    },

    /** Update the draft, then publish, in an outer transaction that catches the publish error. */
    async updateAndPublishInTransaction({ strapi }, { documentId, data, failCreateOf: version }) {
      await withFailingCreateOf(version, () =>
        strapi.db.transaction(async () => {
          await strapi.documents(ARTICLE_UID).update({ documentId, data });
          try {
            await strapi.documents(ARTICLE_UID).publish({ documentId });
          } catch {
            // The caller handles the failed publish and goes on
          }
        })
      );
    },

    /** discardDraft in an outer transaction that catches its error: returns the error. */
    async discardDraftInTransaction(
      { strapi, serializeError },
      { documentId, failCreateOf: version }
    ) {
      let discardError;
      await withFailingCreateOf(version, () =>
        strapi.db.transaction(async () => {
          try {
            await strapi.documents(ARTICLE_UID).discardDraft({ documentId });
          } catch (error) {
            discardError = error;
          }
        })
      );

      return { discardError: discardError === undefined ? null : serializeError(discardError) };
    },

    /**
     * Create with status published in an outer transaction that catches the error, then settle
     * the transaction hooks: returns the entry.create events emitted meanwhile.
     */
    async createPublishedInTransaction({ strapi }, { data, failCreateOf: version }) {
      const created = [];
      const stopListening = strapi.eventHub.on('entry.create', (event) => {
        created.push(event);
      });

      try {
        await withFailingCreateOf(version, async () => {
          await strapi.db.transaction(async () => {
            try {
              await strapi.documents(ARTICLE_UID).create({ data, status: 'published' });
            } catch {
              // The caller handles the failed create and goes on
            }
          });
          await strapi.db.settleTransactionHooks();
        });
      } finally {
        stopListening();
      }

      return { created };
    },
  },
};
