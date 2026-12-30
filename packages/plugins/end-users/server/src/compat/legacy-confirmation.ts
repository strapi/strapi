import { createHash } from 'node:crypto';
import type { Core } from '@strapi/types';

import { USER_UID } from '../constants';
import { readLegacyCutover } from './legacy-jwt';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The columns users-permissions kept on its user, which the user type carries while compatibility is
 * on and, after a migration, until `migration.cleanup` deletes them: the migration copies them (and
 * hashes the confirmation tokens), a rollback reads them, and an old `?confirmation=` link is read
 * from `confirmationToken`. A column being there does not mean compatibility is on.
 * Types match users-permissions' own so schema sync never alters a carried column. All are private,
 * hidden in the Content Manager and not writable: none is written by a request, and what writes them
 * on purpose (the migration, the mirrored password, the confirmation link) goes through the database
 * layer, which does not read `writable`.
 */
export const LEGACY_USER_ATTRIBUTES: Readonly<
  Record<'password' | 'provider' | 'confirmed' | 'blocked' | 'confirmationToken', object>
> = {
  password: {
    type: 'password',
    configurable: false,
    private: true,
    searchable: false,
    visible: false,
    writable: false,
  },
  provider: {
    type: 'string',
    configurable: false,
    private: true,
    visible: false,
    writable: false,
  },
  confirmed: {
    type: 'boolean',
    default: false,
    configurable: false,
    private: true,
    visible: false,
    writable: false,
  },
  blocked: {
    type: 'boolean',
    default: false,
    configurable: false,
    private: true,
    visible: false,
    writable: false,
  },
  confirmationToken: {
    type: 'string',
    configurable: false,
    private: true,
    searchable: false,
    visible: false,
    writable: false,
  },
};

const LEGACY_TOKEN = /^[0-9a-f]{40}$/;

/** users-permissions made a confirmation token of 20 random bytes, as 40 lowercase hex characters. */
export const isLegacyConfirmationToken = (value: string): boolean => LEGACY_TOKEN.test(value);

/** How long after the migration a link users-permissions mailed still confirms, in days. */
export const LEGACY_CONFIRMATION_DAYS = 7;

/**
 * What the carried column holds: the SHA-256 of the token, in hex. The migration replaces each
 * plaintext token with it, so a copy of the table does not hand out a link that confirms an address.
 */
export const hashConfirmationToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

export type LegacyConfirmation = { documentId: string; confirmedNow: boolean } | null;

/**
 * Confirms the address the token was mailed for and clears the token, in one transaction that first
 * locks the user's row, so a link used twice at the same moment confirms once. `confirmedNow` is
 * false when the address was already confirmed; an unknown token is `null`. A link works for
 * `LEGACY_CONFIRMATION_DAYS` after the migration's cut-over and not after: with no completed
 * migration recorded, or past that day, every token is unknown.
 */
export const confirmLegacyToken = async (
  strapi: Core.Strapi,
  token: string,
  now: Date = new Date()
): Promise<LegacyConfirmation> => {
  const cutover = await readLegacyCutover(strapi);

  if (!cutover || cutover.getTime() + LEGACY_CONFIRMATION_DAYS * DAY_MS <= now.getTime()) {
    return null;
  }

  const hashed = hashConfirmationToken(token);

  return (await strapi.db.transaction(async (): Promise<LegacyConfirmation> => {
    const row = (await strapi.db
      .queryBuilder(USER_UID)
      .select(['id', 'documentId', 'emailVerified'])
      .where({ confirmationToken: hashed })
      .first()
      .forUpdate()
      .execute()) as { id: number | string; documentId: string; emailVerified?: boolean } | null;

    if (!row) {
      return null;
    }

    const confirmedNow = row.emailVerified !== true;

    await strapi.db.query(USER_UID).update({
      where: { id: row.id },
      data: { emailVerified: true, confirmationToken: null },
    });

    return { documentId: row.documentId, confirmedNow };
  })) as LegacyConfirmation;
};
