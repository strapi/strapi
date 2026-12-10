import { createdAtAttribute, userForeignKey, userIdAttribute, type MfaModel } from './shared';

export const EVENT_UID = 'admin::mfa-event';

const tableName = 'strapi_admin_mfa_events';

/** Security notices surfaced in-app, and the source of the account-scoped attempt counter. */
export const mfaEvent: MfaModel = {
  uid: EVENT_UID,
  tableName,
  singularName: 'mfa-event',
  attributes: {
    id: { type: 'increments' },
    userId: userIdAttribute(),
    type: { type: 'string', column: { notNullable: true } },
    metadata: { type: 'json' },
    seenAt: { type: 'datetime' },
    // The login family whose request caused the event; null for system and login-failure events
    familyId: { type: 'string' },
    createdAt: createdAtAttribute(),
  },
  indexes: [
    // The attempt count, the prune and the lists all read one user's rows by age
    {
      name: `${tableName}_user_id_created_at_index`,
      columns: ['user_id', 'created_at'],
      type: null,
    },
    // The throttle counts one type for one user; the acknowledgement marker is read the same way
    { name: `${tableName}_user_id_type_index`, columns: ['user_id', 'type'], type: null },
  ],
  foreignKeys: [userForeignKey(tableName)],
};
