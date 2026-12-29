import { describe, expect, it, vi } from 'vitest';
import type { Core } from '@strapi/types';

import { deleteRecords } from '../strategies/restore';
import { getProtectedTransferUIDs, normalizeRemoteRestoreOptions } from '../../../transfer-policy';

const CONTENT_TYPE_UIDS = ['api::article.article', 'admin::user'];

const INTERNAL_MODEL_UIDS = [
  'strapi::core-store',
  'strapi::webhook',
  'plugin::content-manager.history-version',
  'admin::mfa-factor',
  'admin::mfa-user-state',
  'admin::mfa-recovery-code',
];

const PROTECTED_MODEL_UIDS = INTERNAL_MODEL_UIDS.filter((uid) => uid.startsWith('admin::'));

/**
 * Records which uids the restore strategy clears. Content types go through the entity query
 * (findMany first), internal models straight to deleteMany.
 */
const createStrapi = () => {
  const cleared = new Set<string>();

  const query = vi.fn((uid: string) => ({
    findMany: vi.fn(async () => {
      cleared.add(uid);
      return [];
    }),
    deleteMany: vi.fn(async () => {
      cleared.add(uid);
      return { count: 1 };
    }),
  }));

  const strapi = {
    contentTypes: Object.fromEntries(
      CONTENT_TYPE_UIDS.map((uid) => [uid, { uid, attributes: {} }])
    ),
    get: vi.fn((name: string) => {
      if (name !== 'models') {
        throw new Error(`Unexpected container lookup: ${name}`);
      }

      return {
        get: () => [
          ...CONTENT_TYPE_UIDS.map((uid) => ({ uid })),
          ...INTERNAL_MODEL_UIDS.map((uid) => ({ uid })),
        ],
      };
    }),
    db: { query },
  } as unknown as Core.Strapi;

  return { strapi, cleared };
};

const noConfiguration = { coreStore: false, webhook: false };

describe('restore strategy and protected admin models', () => {
  it('clears internal models that are not excluded', async () => {
    const { strapi, cleared } = createStrapi();

    await deleteRecords(strapi, { configuration: noConfiguration });

    for (const uid of PROTECTED_MODEL_UIDS) {
      expect(cleared).toContain(uid);
    }
  });

  it('keeps admin models when the protected transfer uids are excluded', async () => {
    const { strapi, cleared } = createStrapi();

    await deleteRecords(strapi, {
      entities: { exclude: getProtectedTransferUIDs(strapi) },
      configuration: noConfiguration,
    });

    for (const uid of [...PROTECTED_MODEL_UIDS, 'admin::user']) {
      expect(cleared).not.toContain(uid);
    }

    expect(cleared).toContain('api::article.article');
    expect(cleared).toContain('plugin::content-manager.history-version');
  });

  it('lets exclude win when include also lists an admin model', async () => {
    const { strapi, cleared } = createStrapi();

    await deleteRecords(strapi, {
      entities: {
        include: ['api::article.article', 'admin::mfa-factor'],
        exclude: getProtectedTransferUIDs(strapi),
      },
      configuration: noConfiguration,
    });

    expect([...cleared]).toEqual(['api::article.article']);
  });

  it('keeps admin models with the normalized remote push restore options', async () => {
    const { strapi, cleared } = createStrapi();

    await deleteRecords(
      strapi,
      normalizeRemoteRestoreOptions(strapi, {
        entities: { include: ['api::article.article', 'admin::mfa-recovery-code'] },
        configuration: noConfiguration,
      })
    );

    expect([...cleared]).toEqual(['api::article.article']);
  });
});
