import { describe, expect, it } from 'vitest';
import type { Core } from '@strapi/types';

import {
  confirmLegacyToken,
  hashConfirmationToken,
  isLegacyConfirmationToken,
} from '../legacy-confirmation';
import { createTransaction } from '../../__tests__/utils/fake-strapi';

// Built at run time: a secret-shaped literal does not belong in a test file
const hex = (char: string, length = 40) => char.repeat(length);

const CUTOVER = new Date('2026-12-01T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

/** The row keeps the hash of the token, as the migration leaves it */
const setup = (
  row: { id: number; documentId: string; emailVerified: boolean; token: string },
  record: unknown = { status: 'completed', cutoverAt: CUTOVER.toISOString() }
) => {
  const state = { ...row, token: hashConfirmationToken(row.token) as string | null };
  const locked: string[] = [];
  const strapi = {
    store: () => ({ get: async () => record }),
    db: {
      transaction: createTransaction().transaction,
      queryBuilder() {
        let wanted: string | undefined;
        const builder = {
          select: () => builder,
          where(where: { confirmationToken: string }) {
            wanted = where.confirmationToken;
            return builder;
          },
          first: () => builder,
          forUpdate() {
            locked.push(String(wanted));
            return builder;
          },
          async execute() {
            return state.token !== null && state.token === wanted
              ? { id: state.id, documentId: state.documentId, emailVerified: state.emailVerified }
              : null;
          },
        };

        return builder;
      },
      query: () => ({
        async update({ data }: { data: { emailVerified: boolean; confirmationToken: null } }) {
          state.emailVerified = data.emailVerified;
          state.token = data.confirmationToken;
        },
      }),
    },
  } as unknown as Core.Strapi;

  return { strapi, state, locked };
};

describe('legacy confirmation', () => {
  it('recognizes a forty-character lowercase hex token and nothing else', () => {
    expect(isLegacyConfirmationToken(hex('a'))).toBe(true);
    expect(isLegacyConfirmationToken(hex('0f', 20))).toBe(true);
    expect(isLegacyConfirmationToken(hex('a', 39))).toBe(false);
    expect(isLegacyConfirmationToken(hex('a', 41))).toBe(false);
    expect(isLegacyConfirmationToken(hex('A'))).toBe(false);
    expect(isLegacyConfirmationToken(hex('g'))).toBe(false);
    expect(isLegacyConfirmationToken('a.b.c')).toBe(false);
  });

  it('confirms once and clears the token, and a second call finds nothing', async () => {
    const token = hex('c');
    const { strapi, state, locked } = setup({
      id: 7,
      documentId: 'doc7',
      emailVerified: false,
      token,
    });

    await expect(
      confirmLegacyToken(strapi, token, new Date(CUTOVER.getTime() + DAY))
    ).resolves.toEqual({
      documentId: 'doc7',
      confirmedNow: true,
    });
    expect(state).toMatchObject({ emailVerified: true, token: null });
    // The row is looked up by the hash, never by the token itself
    expect(locked).toEqual([hashConfirmationToken(token)]);
    expect(locked).not.toContain(token);

    await expect(
      confirmLegacyToken(strapi, token, new Date(CUTOVER.getTime() + DAY))
    ).resolves.toBeNull();
  });

  it('says it did not confirm now when the address was already confirmed', async () => {
    const token = hex('d');
    const { strapi } = setup({ id: 1, documentId: 'doc1', emailVerified: true, token });

    await expect(
      confirmLegacyToken(strapi, token, new Date(CUTOVER.getTime() + DAY))
    ).resolves.toEqual({
      documentId: 'doc1',
      confirmedNow: false,
    });
  });

  it('hashes a token the way the column holds it: SHA-256, in hex', () => {
    expect(hashConfirmationToken(hex('a'))).toMatch(/^[0-9a-f]{64}$/);
    expect(hashConfirmationToken(hex('a'))).not.toBe(hashConfirmationToken(hex('b')));
  });

  it('works for seven days after the migration and not after', async () => {
    const token = hex('e');
    const row = { id: 2, documentId: 'doc2', emailVerified: false, token };
    const lastMoment = new Date(CUTOVER.getTime() + 7 * DAY - 1);
    const atSeven = new Date(CUTOVER.getTime() + 7 * DAY);

    await expect(confirmLegacyToken(setup(row).strapi, token, lastMoment)).resolves.toMatchObject({
      confirmedNow: true,
    });

    const late = setup(row);

    await expect(confirmLegacyToken(late.strapi, token, atSeven)).resolves.toBeNull();
    // An expired link confirms nothing and leaves the row as it was
    expect(late.state).toMatchObject({ emailVerified: false });
    expect(late.locked).toEqual([]);
  });

  it('refuses every token when no completed migration is recorded', async () => {
    const token = hex('f');
    const { strapi } = setup(
      { id: 3, documentId: 'doc3', emailVerified: false, token },
      { status: 'running', cutoverAt: CUTOVER.toISOString() }
    );

    await expect(confirmLegacyToken(strapi, token, CUTOVER)).resolves.toBeNull();
  });
});
