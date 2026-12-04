import type { Core } from '@strapi/types';

const ADMIN_USER_UID = 'admin::user';
const ADMIN_USERS_TABLE = 'admin_users';
const PREFERED_LANGUAGE_COLUMN = 'prefered_language';

type Migration = Parameters<
  Core.Strapi['db']['migrations']['providers']['internal']['register']
>[0];

/**
 * Migrates persisted admin UI language from the legacy Danish code `dk` to ISO 639-1 `da`.
 */
export const migrateAdminPreferedLanguageDkToDa: Migration = {
  name: 'admin::migrate-prefered-language-dk-to-da',
  async up(trx, db) {
    const hasTable = await db.hasTable(ADMIN_USERS_TABLE, trx);

    if (!hasTable) {
      return;
    }

    const hasColumn = await db.hasColumn(ADMIN_USERS_TABLE, PREFERED_LANGUAGE_COLUMN, trx);

    if (!hasColumn) {
      return;
    }

    // The column exists, so the model has the attribute. The query builder takes attribute names
    // in `where` and column names in `update`.
    await db
      .queryBuilder(ADMIN_USER_UID)
      .update({ [PREFERED_LANGUAGE_COLUMN]: 'da' })
      .where({ preferedLanguage: 'dk' })
      .transacting(trx)
      .execute();
  },
  async down() {
    throw new Error('not implemented');
  },
};
