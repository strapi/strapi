/**
 * Pins the entry reads of content-releases whose results it types by hand:
 * - `getEntryStatus` (`server/src/utils/index.ts`): the published version of a release action
 *   entry, fetched with `fields: ['updatedAt']`, carries `updatedAt` as an ISO string, which the
 *   function passes to `new Date`.
 * - `readDraftVersions` (`server/src/services/release-action.ts`): the draft version, read the same
 *   way by `documentId` or with `findFirst`, carries `updatedAt` as an ISO string.
 * - `filterExistingEntries` (`server/src/services/release-action.ts`): the entries read with
 *   `fields: ['documentId', 'locale']` carry `locale` as a string on a localized content type,
 *   and no `locale` on a content type that is not localized (its read does not select it).
 *
 * The reads run in the server (server/entry-reads.js), which returns a `Date` as `{ $date }`, so
 * the string checks below still fail on a `Date`.
 */
import path from 'node:path';

import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { setupApp, type TestApp } from '../../helpers';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const articleUID: UID.ContentType = 'api::entry-date-article.entry-date-article';
const localizedArticleUID: UID.ContentType =
  'api::entry-date-localized-article.entry-date-localized-article';

type Entry = { documentId: string; locale?: string | null } & Record<string, unknown>;

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'releases-entry-status-dates',
    scaffold(app) {
      scaffoldContentType(app, {
        singularName: 'entry-date-article',
        pluralName: 'entry-date-articles',
        displayName: 'Entry Date Article',
        draftAndPublish: true,
        attributes: {
          title: { type: 'string' },
        },
      });
      scaffoldContentType(app, {
        singularName: 'entry-date-localized-article',
        pluralName: 'entry-date-localized-articles',
        displayName: 'Entry Date Localized Article',
        draftAndPublish: true,
        pluginOptions: { i18n: { localized: true } },
        attributes: {
          title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
        },
      });
      scaffoldServerScript(app, path.join(__dirname, 'server/entry-reads.js'));
    },
    seed: { locales: [{ code: 'fr', name: 'French' }] },
  });
});

afterAll(stopAllServers);

describe('Content Releases: entry status dates', () => {
  const read = <T>(uid: UID.ContentType, method: string, params: Record<string, unknown>) =>
    runInServer<T>(ctx.server, 'entry-reads', 'read', { uid, method, params });

  test('the published entry read with fields [updatedAt] carries updatedAt as an ISO string', async () => {
    const draft = await documents<Entry>(ctx.server, articleUID, 'create', {
      data: { title: 'Article' },
    });
    await documents(ctx.server, articleUID, 'publish', { documentId: draft.documentId });

    // Same read as getEntryStatus: the entry is the draft the release action points to
    const publishedEntry = await read<Entry | null>(articleUID, 'findOne', {
      documentId: draft.documentId,
      locale: draft.locale,
      status: 'published',
      fields: ['updatedAt'],
    });

    expect(publishedEntry).not.toBeNull();
    expect(typeof publishedEntry?.updatedAt).toBe('string');
    expect(publishedEntry?.updatedAt).toMatch(ISO_DATE);
  });

  test.each([
    ['by documentId', true],
    ['with findFirst', false],
  ])(
    'the draft entry read %s with fields [updatedAt] carries updatedAt as an ISO string',
    async (_, byDocumentId) => {
      const created = await documents<Entry>(ctx.server, articleUID, 'create', {
        data: { title: 'Draft' },
      });

      // Same read as readDraftVersions
      const params = {
        locale: created.locale ?? undefined,
        status: 'draft' as const,
        fields: ['updatedAt'],
      };
      const draft = byDocumentId
        ? await read<Entry | null>(articleUID, 'findOne', {
            ...params,
            documentId: created.documentId,
          })
        : await read<Entry | null>(articleUID, 'findFirst', params);

      expect(draft).not.toBeNull();
      expect(typeof draft?.updatedAt).toBe('string');
      expect(draft?.updatedAt).toMatch(ISO_DATE);
    }
  );

  test('the entries of a localized content type read with fields [documentId, locale] carry locale as a string', async () => {
    const created = await documents<Entry>(ctx.server, localizedArticleUID, 'create', {
      data: { title: 'Article' },
      locale: 'en',
    });
    await documents(ctx.server, localizedArticleUID, 'update', {
      documentId: created.documentId,
      locale: 'fr',
      data: { title: 'Article FR' },
    });

    // Same read as filterExistingEntries for a localized content type
    const entries = await read<Entry[]>(localizedArticleUID, 'findMany', {
      filters: { documentId: { $in: [created.documentId] } },
      fields: ['documentId', 'locale'],
      locale: '*',
    });

    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.locale).sort()).toEqual(['en', 'fr']);
    for (const entry of entries) {
      expect(entry.documentId).toBe(created.documentId);
      expect(typeof entry.locale).toBe('string');
    }
  });

  test('the entries of a content type that is not localized read with fields [documentId] carry no locale', async () => {
    const created = await documents<Entry>(ctx.server, articleUID, 'create', {
      data: { title: 'Article' },
    });

    // Same read as filterExistingEntries for a content type that is not localized
    const entries = await read<Entry[]>(articleUID, 'findMany', {
      filters: { documentId: { $in: [created.documentId] } },
      fields: ['documentId'],
    });

    expect(entries).toHaveLength(1);
    expect(entries[0].documentId).toBe(created.documentId);
    expect(entries[0].locale).toBeUndefined();
  });
});
