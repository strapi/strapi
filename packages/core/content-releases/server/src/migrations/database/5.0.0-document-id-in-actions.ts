import { async } from '@strapi/utils';

import { sql } from '@strapi/database';
import type { Migration, Database, Transaction } from '@strapi/database';

const RELEASE_ACTIONS_TABLE = 'strapi_release_actions';

type ReleaseActionRow = {
  id: number;
  target_type: string;
  target_id: number;
};

/**
 * On v4, release actions are linked with entries using the built in Polymorphic relations.
 *
 * On v5, we are going to save entryDocumentId on the release action and make the link manually.
 * This because entryId is not a reliable way to link documents, as it can change.
 */
export const addEntryDocumentToReleaseActions: Migration = {
  name: 'content-releases::5.0.0-add-entry-document-id-to-release-actions',
  async up(trx: Transaction, db: Database) {
    // Check if the table exists
    const hasTable = await db.hasTable(RELEASE_ACTIONS_TABLE, trx);

    if (!hasTable) {
      return;
    }

    const hasPolymorphicColumn = await db.hasColumn(RELEASE_ACTIONS_TABLE, 'target_id', trx);

    // If user has PolymorphicColumn means that is coming from v4
    if (hasPolymorphicColumn) {
      const table = db.table(RELEASE_ACTIONS_TABLE);
      const entryDocumentId = sql.identifier('entry_document_id');

      // First time coming from v4 user doesn't have entryDocumentId
      // but we double check to avoid errors
      const hasEntryDocumentIdColumn = await db.hasColumn(
        RELEASE_ACTIONS_TABLE,
        'entry_document_id',
        trx
      );

      if (!hasEntryDocumentIdColumn) {
        // The type of a string attribute on every dialect
        await trx.execute(sql`alter table ${table} add column ${entryDocumentId} varchar(255)`);
      }

      const { rows: releaseActions } = await trx.execute<ReleaseActionRow>(
        sql`select * from ${table}`
      );

      await async.map(releaseActions, async (action: ReleaseActionRow) => {
        const { target_type: targetType, target_id: targetId } = action;

        const entry = await db.query(targetType).findOne({ where: { id: targetId } });

        if (entry) {
          await trx.execute(
            sql`update ${table} set ${entryDocumentId} = ${entry.documentId} where ${sql.identifier('id')} = ${action.id}`
          );
        }
      });
    }
  },
  async down() {
    throw new Error('not implemented');
  },
};
