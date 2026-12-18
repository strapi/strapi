// The Document Service is what this file tests: it calls it through `documents()`, in the server.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { documents, queryDb, stopAllServers } from '@strapi/tests-shared';
import type { Data } from '@strapi/types';

import { createContentAPIClient } from '../../../helpers';
import type { Fixture } from '../utils/fixtures';
import { asRq, type Rq } from '../utils/rq';
import { withoutFixtures as resources } from './resources/article-query';
import { ARTICLE_UID, setupDocumentServiceApp, type DocumentServiceApp } from './utils';

type ApiEntry = {
  documentId: Data.DocumentID;
  locale: string;
  publishedAt: string | null;
  title?: string;
};

type PublicationFilter =
  | 'never-published'
  | 'has-published-version'
  | 'modified'
  | 'unmodified'
  | 'never-published-document'
  | 'has-published-version-document'
  | 'published-without-draft'
  | 'published-with-draft';
type Status = 'draft' | 'published';

let ctx: DocumentServiceApp;
let rqContent: Rq;

const PF_PREFIX = 'PF-';

const toPairKey = (entry: Pick<ApiEntry, 'documentId' | 'locale'>) =>
  `${entry.documentId}:${entry.locale}`;

const sortKeys = (keys: string[]) => [...keys].sort();

const assertExactRows = (rows: ApiEntry[], expectedPairs: string[], expectedStatus: Status) => {
  const actualPairs = sortKeys(rows.map(toPairKey));
  expect(actualPairs).toEqual(sortKeys(expectedPairs));

  rows.forEach((row) => {
    if (expectedStatus === 'draft') {
      expect(row.publishedAt).toBeNull();
    } else {
      expect(row.publishedAt).not.toBeNull();
    }
  });
};

const findArticles = async (params: Record<string, unknown>) => {
  return documents<ApiEntry[]>(ctx.server, ARTICLE_UID, 'findMany', params);
};

/** Only rows created in this suite (ignores shared fixture articles). */
const corpusFilters = (corpusDocumentIds: Data.DocumentID[]) => ({
  $and: [{ documentId: { $in: corpusDocumentIds } }, { title: { $startsWith: PF_PREFIX } }],
});

const mergeFilters = (
  corpusDocumentIds: Data.DocumentID[],
  extra?: Record<string, unknown>
): Record<string, unknown> => {
  const base = corpusFilters(corpusDocumentIds);
  if (!extra || Object.keys(extra).length === 0) {
    return base;
  }
  return { $and: [extra, base] };
};

const findPfArticles = async (
  params: Record<string, unknown>,
  corpusDocumentIds: Data.DocumentID[]
): Promise<ApiEntry[]> => {
  const { filters: extraFilters, ...rest } = params;
  return findArticles({
    locale: '*',
    ...rest,
    filters: mergeFilters(corpusDocumentIds, extraFilters as Record<string, unknown> | undefined),
  });
};

/** REST query: corpus documentId $in + title prefix inside $and (nested shape for qs.stringify). */
const buildPublicationFilterRestQs = (
  corpusDocumentIds: Data.DocumentID[],
  publicationFilter: PublicationFilter | undefined,
  status: Status | undefined
): Record<string, unknown> => {
  const query: Record<string, unknown> = {
    locale: '*',
    filters: {
      $and: [
        { documentId: { $in: [...corpusDocumentIds] } },
        { title: { $startsWith: PF_PREFIX } },
      ],
    },
  };

  if (status) {
    query.status = status;
  }
  if (publicationFilter) {
    query.publicationFilter = publicationFilter;
  }

  return query;
};

/** REST query with deprecated `hasPublishedVersion` (strings match typical `?hasPublishedVersion=true` clients). */
const buildHasPublishedVersionRestQs = (
  corpusDocumentIds: Data.DocumentID[],
  hasPublishedVersion: 'true' | 'false',
  status: Status | undefined
): Record<string, unknown> => {
  const query: Record<string, unknown> = {
    locale: '*',
    filters: {
      $and: [
        { documentId: { $in: [...corpusDocumentIds] } },
        { title: { $startsWith: PF_PREFIX } },
      ],
    },
    hasPublishedVersion,
  };

  if (status) {
    query.status = status;
  }

  return query;
};

const getPfArticlesRest = async (
  status: Status | undefined,
  publicationFilter: PublicationFilter | undefined,
  corpusDocumentIds: Data.DocumentID[]
): Promise<ApiEntry[]> => {
  const res = await rqContent({
    method: 'GET',
    url: '/articles',
    qs: buildPublicationFilterRestQs(corpusDocumentIds, publicationFilter, status),
  });

  expect(res.statusCode).toBe(200);
  expect(Array.isArray(res.body.data)).toBe(true);

  return (res.body.data ?? []) as ApiEntry[];
};

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({ name: 'document-service-publication-filter', resources });
  rqContent = asRq(createContentAPIClient(ctx.server, { token: ctx.token }));
});

afterAll(stopAllServers);

describe('Document Service - publicationFilter', () => {
  let neverPublishedId: Data.DocumentID;
  let modifiedId: Data.DocumentID;
  let unmodifiedId: Data.DocumentID;
  let mixedId: Data.DocumentID;

  let noiseNeverOnlyId: Data.DocumentID;
  let noiseModifiedId: Data.DocumentID;
  let noiseUnmodifiedId: Data.DocumentID;
  let partialLocaleId: Data.DocumentID;
  let splitLocaleId: Data.DocumentID;
  /** Published row exists for EN but draft row removed (data-shape edge case). */
  let orphanPublishedOnlyId: Data.DocumentID;
  /** Third locale (es) — never published; catches locale column dropped in subqueries. */
  let esOnlyNeverId: Data.DocumentID;
  /** EN + NL both modified after publish; catches documentId-only merge dropping a locale. */
  let bothLocalesModifiedId: Data.DocumentID;
  /** EN published+unmodified, NL draft-only (inverse of splitLocale shape). */
  let inverseSplitId: Data.DocumentID;

  let corpusDocumentIds: Data.DocumentID[];

  const expected = {
    neverPublishedPairs: [] as string[],
    hasPublishedPairsDraft: [] as string[],
    hasPublishedPairsPublished: [] as string[],
    modifiedPairs: [] as string[],
    unmodifiedPairs: [] as string[],
    /** Draft rows whose document has no published row in any locale. */
    neverPublishedDocumentDraftPairs: [] as string[],
    /** Draft rows whose document has at least one published row (any locale). */
    hasPublishedVersionDocumentDraftPairs: [] as string[],
    /** Published rows with no draft peer for the same (documentId, locale) — orphan published. */
    publishedWithoutDraftPublishedPairs: [] as string[],
  };

  beforeAll(async () => {
    const neverDraftEn = await documents<ApiEntry>(ctx.server, ARTICLE_UID, 'create', {
      status: 'draft',
      locale: 'en',
      data: { title: 'PF-Never-EN' },
    });
    neverPublishedId = neverDraftEn.documentId;

    await documents(ctx.server, ARTICLE_UID, 'update', {
      status: 'draft',
      documentId: neverPublishedId,
      locale: 'nl',
      data: { title: 'PF-Never-NL' },
    });

    const noiseNever = await documents<ApiEntry>(ctx.server, ARTICLE_UID, 'create', {
      status: 'draft',
      locale: 'en',
      data: { title: 'PF-Noise-Never-Only-EN' },
    });
    noiseNeverOnlyId = noiseNever.documentId;

    const modifiedDraft = await documents<ApiEntry>(ctx.server, ARTICLE_UID, 'create', {
      status: 'draft',
      locale: 'en',
      data: { title: 'PF-Modified-EN-v1' },
    });
    modifiedId = modifiedDraft.documentId;
    await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: modifiedId, locale: 'en' });
    await documents(ctx.server, ARTICLE_UID, 'update', {
      status: 'draft',
      documentId: modifiedId,
      locale: 'en',
      data: { title: 'PF-Modified-EN-v2' },
    });

    const noiseModDraft = await documents<ApiEntry>(ctx.server, ARTICLE_UID, 'create', {
      status: 'draft',
      locale: 'en',
      data: { title: 'PF-Noise-Modified-v1' },
    });
    noiseModifiedId = noiseModDraft.documentId;
    await documents(ctx.server, ARTICLE_UID, 'publish', {
      documentId: noiseModifiedId,
      locale: 'en',
    });
    await documents(ctx.server, ARTICLE_UID, 'update', {
      status: 'draft',
      documentId: noiseModifiedId,
      locale: 'en',
      data: { title: 'PF-Noise-Modified-v2' },
    });

    const unmodifiedDraft = await documents<ApiEntry>(ctx.server, ARTICLE_UID, 'create', {
      status: 'draft',
      locale: 'en',
      data: { title: 'PF-Unmodified-EN-v1' },
    });
    unmodifiedId = unmodifiedDraft.documentId;
    await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: unmodifiedId, locale: 'en' });

    const noiseUnmodDraft = await documents<ApiEntry>(ctx.server, ARTICLE_UID, 'create', {
      status: 'draft',
      locale: 'en',
      data: { title: 'PF-Noise-Unmodified-v1' },
    });
    noiseUnmodifiedId = noiseUnmodDraft.documentId;
    await documents(ctx.server, ARTICLE_UID, 'publish', {
      documentId: noiseUnmodifiedId,
      locale: 'en',
    });

    const mixedDraftEn = await documents<ApiEntry>(ctx.server, ARTICLE_UID, 'create', {
      status: 'draft',
      locale: 'en',
      data: { title: 'PF-Mixed-EN-v1' },
    });
    mixedId = mixedDraftEn.documentId;
    await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: mixedId, locale: 'en' });
    await documents(ctx.server, ARTICLE_UID, 'update', {
      status: 'draft',
      documentId: mixedId,
      locale: 'en',
      data: { title: 'PF-Mixed-EN-v2' },
    });

    await documents(ctx.server, ARTICLE_UID, 'update', {
      status: 'draft',
      documentId: mixedId,
      locale: 'nl',
      data: { title: 'PF-Mixed-NL-v1' },
    });
    await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: mixedId, locale: 'nl' });

    const partial = await documents<ApiEntry>(ctx.server, ARTICLE_UID, 'create', {
      status: 'draft',
      locale: 'en',
      data: { title: 'PF-Partial-EN-v1' },
    });
    partialLocaleId = partial.documentId;
    await documents(ctx.server, ARTICLE_UID, 'publish', {
      documentId: partialLocaleId,
      locale: 'en',
    });
    await documents(ctx.server, ARTICLE_UID, 'update', {
      status: 'draft',
      documentId: partialLocaleId,
      locale: 'en',
      data: { title: 'PF-Partial-EN-v2' },
    });
    await documents(ctx.server, ARTICLE_UID, 'update', {
      status: 'draft',
      documentId: partialLocaleId,
      locale: 'nl',
      data: { title: 'PF-Partial-NL-Draft-Only' },
    });

    const split = await documents<ApiEntry>(ctx.server, ARTICLE_UID, 'create', {
      status: 'draft',
      locale: 'en',
      data: { title: 'PF-Split-EN-Never' },
    });
    splitLocaleId = split.documentId;
    await documents(ctx.server, ARTICLE_UID, 'update', {
      status: 'draft',
      documentId: splitLocaleId,
      locale: 'nl',
      data: { title: 'PF-Split-NL-v1' },
    });
    await documents(ctx.server, ARTICLE_UID, 'publish', {
      documentId: splitLocaleId,
      locale: 'nl',
    });

    const orphanDraft = await documents<ApiEntry>(ctx.server, ARTICLE_UID, 'create', {
      status: 'draft',
      locale: 'en',
      data: { title: 'PF-Orphan-Published-Only-EN' },
    });
    orphanPublishedOnlyId = orphanDraft.documentId;
    await documents(ctx.server, ARTICLE_UID, 'publish', {
      documentId: orphanPublishedOnlyId,
      locale: 'en',
    });

    const draftToDelete = await queryDb<Fixture | null>(ctx.server, ARTICLE_UID, 'findOne', {
      where: {
        documentId: orphanPublishedOnlyId,
        locale: 'en',
        publishedAt: null,
      },
    });
    if (!draftToDelete?.id) {
      throw new Error('Expected draft row to delete for orphan published-only fixture');
    }
    await queryDb(ctx.server, ARTICLE_UID, 'delete', { where: { id: draftToDelete.id } });

    const esOnlyDraft = await documents<ApiEntry>(ctx.server, ARTICLE_UID, 'create', {
      status: 'draft',
      locale: 'es',
      data: { title: 'PF-Es-Only-Never' },
    });
    esOnlyNeverId = esOnlyDraft.documentId;

    const bothModDraftEn = await documents<ApiEntry>(ctx.server, ARTICLE_UID, 'create', {
      status: 'draft',
      locale: 'en',
      data: { title: 'PF-BothMod-EN-v1' },
    });
    bothLocalesModifiedId = bothModDraftEn.documentId;
    await documents(ctx.server, ARTICLE_UID, 'publish', {
      documentId: bothLocalesModifiedId,
      locale: 'en',
    });
    await documents(ctx.server, ARTICLE_UID, 'update', {
      status: 'draft',
      documentId: bothLocalesModifiedId,
      locale: 'en',
      data: { title: 'PF-BothMod-EN-v2' },
    });
    await documents(ctx.server, ARTICLE_UID, 'update', {
      status: 'draft',
      documentId: bothLocalesModifiedId,
      locale: 'nl',
      data: { title: 'PF-BothMod-NL-v1' },
    });
    await documents(ctx.server, ARTICLE_UID, 'publish', {
      documentId: bothLocalesModifiedId,
      locale: 'nl',
    });
    await documents(ctx.server, ARTICLE_UID, 'update', {
      status: 'draft',
      documentId: bothLocalesModifiedId,
      locale: 'nl',
      data: { title: 'PF-BothMod-NL-v2' },
    });

    const inverseEn = await documents<ApiEntry>(ctx.server, ARTICLE_UID, 'create', {
      status: 'draft',
      locale: 'en',
      data: { title: 'PF-Inverse-EN-v1' },
    });
    inverseSplitId = inverseEn.documentId;
    await documents(ctx.server, ARTICLE_UID, 'publish', {
      documentId: inverseSplitId,
      locale: 'en',
    });
    await documents(ctx.server, ARTICLE_UID, 'update', {
      status: 'draft',
      documentId: inverseSplitId,
      locale: 'nl',
      data: { title: 'PF-Inverse-NL-Draft-Only' },
    });

    corpusDocumentIds = [
      neverPublishedId,
      noiseNeverOnlyId,
      modifiedId,
      noiseModifiedId,
      unmodifiedId,
      noiseUnmodifiedId,
      mixedId,
      partialLocaleId,
      splitLocaleId,
      orphanPublishedOnlyId,
      esOnlyNeverId,
      bothLocalesModifiedId,
      inverseSplitId,
    ];

    expected.neverPublishedPairs = sortKeys([
      `${neverPublishedId}:en`,
      `${neverPublishedId}:nl`,
      `${noiseNeverOnlyId}:en`,
      `${splitLocaleId}:en`,
      `${partialLocaleId}:nl`,
      `${esOnlyNeverId}:es`,
      `${inverseSplitId}:nl`,
    ]);

    expected.hasPublishedPairsDraft = sortKeys([
      `${modifiedId}:en`,
      `${noiseModifiedId}:en`,
      `${unmodifiedId}:en`,
      `${noiseUnmodifiedId}:en`,
      `${mixedId}:en`,
      `${mixedId}:nl`,
      `${partialLocaleId}:en`,
      `${splitLocaleId}:nl`,
      `${bothLocalesModifiedId}:en`,
      `${bothLocalesModifiedId}:nl`,
      `${inverseSplitId}:en`,
    ]);

    expected.hasPublishedPairsPublished = sortKeys([
      `${modifiedId}:en`,
      `${noiseModifiedId}:en`,
      `${unmodifiedId}:en`,
      `${noiseUnmodifiedId}:en`,
      `${mixedId}:en`,
      `${mixedId}:nl`,
      `${partialLocaleId}:en`,
      `${splitLocaleId}:nl`,
      `${bothLocalesModifiedId}:en`,
      `${bothLocalesModifiedId}:nl`,
      `${inverseSplitId}:en`,
    ]);

    expected.modifiedPairs = sortKeys([
      `${modifiedId}:en`,
      `${noiseModifiedId}:en`,
      `${mixedId}:en`,
      `${partialLocaleId}:en`,
      `${bothLocalesModifiedId}:en`,
      `${bothLocalesModifiedId}:nl`,
    ]);

    expected.unmodifiedPairs = sortKeys([
      `${unmodifiedId}:en`,
      `${noiseUnmodifiedId}:en`,
      `${mixedId}:nl`,
      `${splitLocaleId}:nl`,
      `${inverseSplitId}:en`,
    ]);

    expected.neverPublishedDocumentDraftPairs = sortKeys([
      `${neverPublishedId}:en`,
      `${neverPublishedId}:nl`,
      `${noiseNeverOnlyId}:en`,
      `${esOnlyNeverId}:es`,
    ]);

    // `has-published-version-document` is the string mode used when normalizing legacy `hasPublishedVersion: true`
    // (see `has-published-version.api-test.ts`). That legacy filter is document-scoped: draft rows whose `documentId`
    // appears in any published row (any locale). It is strictly broader than pair-scoped `has-published-version`
    // (e.g. splitLocale has draft EN + published NL → both draft rows qualify). The list below must match that
    // contract, not the smaller hand-written set we had before, or CI would contradict the legacy helper.
    expected.hasPublishedVersionDocumentDraftPairs = sortKeys([
      `${modifiedId}:en`,
      `${noiseModifiedId}:en`,
      `${unmodifiedId}:en`,
      `${noiseUnmodifiedId}:en`,
      `${mixedId}:en`,
      `${mixedId}:nl`,
      `${partialLocaleId}:en`,
      `${partialLocaleId}:nl`,
      `${splitLocaleId}:en`,
      `${splitLocaleId}:nl`,
      `${bothLocalesModifiedId}:en`,
      `${bothLocalesModifiedId}:nl`,
      `${inverseSplitId}:en`,
      `${inverseSplitId}:nl`,
    ]);

    expected.publishedWithoutDraftPublishedPairs = sortKeys([`${orphanPublishedOnlyId}:en`]);
  });

  /**
   * Guarantees deprecated `hasPublishedVersion` and the normalized `publicationFilter` document modes stay
   * identical (same rows for the same corpus). If this fails, a client using only the legacy param would see
   * different results than one using the new param — a breaking regression.
   */
  describe('Legacy hasPublishedVersion ↔ publicationFilter parity', () => {
    const assertSamePairs = (a: ApiEntry[], b: ApiEntry[]) => {
      expect(sortKeys(a.map(toPairKey))).toEqual(sortKeys(b.map(toPairKey)));
    };

    test.each([
      ['draft', 'draft' as const],
      ['published', 'published' as const],
    ])(
      'document service: hasPublishedVersion=true matches publicationFilter=has-published-version-document (status=%s)',
      async (_label, status) => {
        const legacy = await findPfArticles(
          { status, hasPublishedVersion: true },
          corpusDocumentIds
        );
        const mapped = await findPfArticles(
          { status, publicationFilter: 'has-published-version-document' },
          corpusDocumentIds
        );
        assertSamePairs(legacy, mapped);
      }
    );

    test.each([
      ['draft', 'draft' as const],
      ['published', 'published' as const],
    ])(
      'document service: hasPublishedVersion=false matches publicationFilter=never-published-document (status=%s)',
      async (_label, status) => {
        const legacy = await findPfArticles(
          { status, hasPublishedVersion: false },
          corpusDocumentIds
        );
        const mapped = await findPfArticles(
          { status, publicationFilter: 'never-published-document' },
          corpusDocumentIds
        );
        assertSamePairs(legacy, mapped);
      }
    );

    test.each([
      ['draft', 'draft' as const],
      ['published', 'published' as const],
    ])(
      'document service: count() matches for legacy vs mapped params (status=%s)',
      async (_label, status) => {
        const base = {
          locale: '*',
          status,
          filters: corpusFilters(corpusDocumentIds),
        };
        const cTrue = await documents<number>(ctx.server, ARTICLE_UID, 'count', {
          ...base,
          hasPublishedVersion: true,
        });
        const cMappedTrue = await documents<number>(ctx.server, ARTICLE_UID, 'count', {
          ...base,
          publicationFilter: 'has-published-version-document',
        });
        expect(cTrue).toBe(cMappedTrue);

        const cFalse = await documents<number>(ctx.server, ARTICLE_UID, 'count', {
          ...base,
          hasPublishedVersion: false,
        });
        const cMappedFalse = await documents<number>(ctx.server, ARTICLE_UID, 'count', {
          ...base,
          publicationFilter: 'never-published-document',
        });
        expect(cFalse).toBe(cMappedFalse);
      }
    );

    test.each([
      ['draft', 'draft' as const],
      ['published', 'published' as const],
    ])(
      'REST: ?hasPublishedVersion=true matches ?publicationFilter=has-published-version-document (status=%s)',
      async (_label, status) => {
        const legacyRes = await rqContent({
          method: 'GET',
          url: '/articles',
          qs: buildHasPublishedVersionRestQs(corpusDocumentIds, 'true', status),
        });
        const mappedRes = await rqContent({
          method: 'GET',
          url: '/articles',
          qs: buildPublicationFilterRestQs(
            corpusDocumentIds,
            'has-published-version-document',
            status
          ),
        });
        expect(legacyRes.statusCode).toBe(200);
        expect(mappedRes.statusCode).toBe(200);
        assertSamePairs(
          (legacyRes.body.data ?? []) as ApiEntry[],
          (mappedRes.body.data ?? []) as ApiEntry[]
        );
      }
    );

    test.each([
      ['draft', 'draft' as const],
      ['published', 'published' as const],
    ])(
      'REST: ?hasPublishedVersion=false matches ?publicationFilter=never-published-document (status=%s)',
      async (_label, status) => {
        const legacyRes = await rqContent({
          method: 'GET',
          url: '/articles',
          qs: buildHasPublishedVersionRestQs(corpusDocumentIds, 'false', status),
        });
        const mappedRes = await rqContent({
          method: 'GET',
          url: '/articles',
          qs: buildPublicationFilterRestQs(corpusDocumentIds, 'never-published-document', status),
        });
        expect(legacyRes.statusCode).toBe(200);
        expect(mappedRes.statusCode).toBe(200);
        assertSamePairs(
          (legacyRes.body.data ?? []) as ApiEntry[],
          (mappedRes.body.data ?? []) as ApiEntry[]
        );
      }
    );
  });

  describe('document service findMany', () => {
    test.each([
      ['never-published', 'draft', () => expected.neverPublishedPairs],
      ['never-published', 'published', () => []],
      ['has-published-version', 'draft', () => expected.hasPublishedPairsDraft],
      ['has-published-version', 'published', () => expected.hasPublishedPairsPublished],
      ['modified', 'draft', () => expected.modifiedPairs],
      ['modified', 'published', () => expected.modifiedPairs],
      ['unmodified', 'draft', () => expected.unmodifiedPairs],
      ['unmodified', 'published', () => expected.unmodifiedPairs],
      ['never-published-document', 'draft', () => expected.neverPublishedDocumentDraftPairs],
      ['never-published-document', 'published', () => []],
      [
        'has-published-version-document',
        'draft',
        () => expected.hasPublishedVersionDocumentDraftPairs,
      ],
      ['has-published-version-document', 'published', () => expected.hasPublishedPairsPublished],
      ['published-without-draft', 'draft', () => []],
      ['published-without-draft', 'published', () => expected.publishedWithoutDraftPublishedPairs],
      ['published-with-draft', 'draft', () => []],
      ['published-with-draft', 'published', () => expected.hasPublishedPairsPublished],
    ] as const)(
      'returns exact set for publicationFilter=%s with status=%s',
      async (publicationFilter, status, getExpected) => {
        const rows = await findPfArticles(
          {
            status,
            publicationFilter,
          },
          corpusDocumentIds
        );

        assertExactRows(rows, getExpected(), status);
      }
    );

    test('inherits draft status by default when status is omitted', async () => {
      const rows = await findPfArticles({ publicationFilter: 'modified' }, corpusDocumentIds);

      assertExactRows(rows, expected.modifiedPairs, 'draft');
    });

    describe('cohort invariants (partition / locale safety)', () => {
      test('draft modified ∪ draft unmodified = draft has-published-version (disjoint union)', async () => {
        const mod = await findPfArticles(
          { status: 'draft', publicationFilter: 'modified' },
          corpusDocumentIds
        );
        const un = await findPfArticles(
          { status: 'draft', publicationFilter: 'unmodified' },
          corpusDocumentIds
        );
        const hp = await findPfArticles(
          { status: 'draft', publicationFilter: 'has-published-version' },
          corpusDocumentIds
        );
        const modKeys = new Set(mod.map(toPairKey));
        const unKeys = new Set(un.map(toPairKey));
        expect([...modKeys].filter((k) => unKeys.has(k))).toEqual([]);
        expect(sortKeys([...modKeys, ...unKeys])).toEqual(sortKeys(hp.map(toPairKey)));
      });

      test('published modified ∪ published unmodified = published has-published-version (disjoint union)', async () => {
        const mod = await findPfArticles(
          { status: 'published', publicationFilter: 'modified' },
          corpusDocumentIds
        );
        const un = await findPfArticles(
          { status: 'published', publicationFilter: 'unmodified' },
          corpusDocumentIds
        );
        const hp = await findPfArticles(
          { status: 'published', publicationFilter: 'has-published-version' },
          corpusDocumentIds
        );
        const modKeys = new Set(mod.map(toPairKey));
        const unKeys = new Set(un.map(toPairKey));
        expect([...modKeys].filter((k) => unKeys.has(k))).toEqual([]);
        expect(sortKeys([...modKeys, ...unKeys])).toEqual(sortKeys(hp.map(toPairKey)));
      });
    });

    describe('baseline vs filtered (must fail if publicationFilter is ignored)', () => {
      test('never-published draft is a strict subset of all drafts in corpus', async () => {
        const baseline = await findPfArticles({ status: 'draft' }, corpusDocumentIds);
        const filtered = await findPfArticles(
          { status: 'draft', publicationFilter: 'never-published' },
          corpusDocumentIds
        );
        expect(filtered.length).toBeLessThan(baseline.length);
        assertExactRows(filtered, expected.neverPublishedPairs, 'draft');
      });

      test('has-published-version draft is a strict subset of all drafts in corpus', async () => {
        const baseline = await findPfArticles({ status: 'draft' }, corpusDocumentIds);
        const filtered = await findPfArticles(
          { status: 'draft', publicationFilter: 'has-published-version' },
          corpusDocumentIds
        );
        expect(filtered.length).toBeLessThan(baseline.length);
        assertExactRows(filtered, expected.hasPublishedPairsDraft, 'draft');
      });

      test('modified draft is a strict subset of all drafts in corpus', async () => {
        const baseline = await findPfArticles({ status: 'draft' }, corpusDocumentIds);
        const filtered = await findPfArticles(
          { status: 'draft', publicationFilter: 'modified' },
          corpusDocumentIds
        );
        expect(filtered.length).toBeLessThan(baseline.length);
        assertExactRows(filtered, expected.modifiedPairs, 'draft');
      });

      test('unmodified draft is a strict subset of all drafts in corpus', async () => {
        const baseline = await findPfArticles({ status: 'draft' }, corpusDocumentIds);
        const filtered = await findPfArticles(
          { status: 'draft', publicationFilter: 'unmodified' },
          corpusDocumentIds
        );
        expect(filtered.length).toBeLessThan(baseline.length);
        assertExactRows(filtered, expected.unmodifiedPairs, 'draft');
      });

      test('never-published published is empty while baseline published is not', async () => {
        const baseline = await findPfArticles({ status: 'published' }, corpusDocumentIds);
        const filtered = await findPfArticles(
          { status: 'published', publicationFilter: 'never-published' },
          corpusDocumentIds
        );
        expect(baseline.length).toBeGreaterThan(0);
        expect(filtered).toEqual([]);
      });

      test('has-published-version published is a strict superset of modified and unmodified published', async () => {
        const hp = await findPfArticles(
          { status: 'published', publicationFilter: 'has-published-version' },
          corpusDocumentIds
        );
        const mod = await findPfArticles(
          { status: 'published', publicationFilter: 'modified' },
          corpusDocumentIds
        );
        const un = await findPfArticles(
          { status: 'published', publicationFilter: 'unmodified' },
          corpusDocumentIds
        );

        const baselinePublished = await findPfArticles({ status: 'published' }, corpusDocumentIds);

        assertExactRows(hp, expected.hasPublishedPairsPublished, 'published');
        expect(baselinePublished.length).toBeGreaterThan(hp.length);
        expect(hp.length).toBeGreaterThan(mod.length);
        expect(hp.length).toBeGreaterThan(un.length);
        expect(sortKeys(hp.map(toPairKey))).not.toEqual(sortKeys(mod.map(toPairKey)));
        expect(sortKeys(hp.map(toPairKey))).not.toEqual(sortKeys(un.map(toPairKey)));
      });

      test('rejects unknown publicationFilter values', async () => {
        await expect(
          findPfArticles(
            { status: 'draft', publicationFilter: 'not-a-real-filter' },
            corpusDocumentIds
          )
        ).rejects.toThrow();
      });
    });
  });

  describe('REST API', () => {
    test.each([
      ['never-published', 'draft', () => expected.neverPublishedPairs],
      ['never-published', 'published', () => []],
      ['has-published-version', 'draft', () => expected.hasPublishedPairsDraft],
      ['has-published-version', 'published', () => expected.hasPublishedPairsPublished],
      ['modified', 'draft', () => expected.modifiedPairs],
      ['modified', 'published', () => expected.modifiedPairs],
      ['unmodified', 'draft', () => expected.unmodifiedPairs],
      ['unmodified', 'published', () => expected.unmodifiedPairs],
      ['never-published-document', 'draft', () => expected.neverPublishedDocumentDraftPairs],
      ['never-published-document', 'published', () => []],
      [
        'has-published-version-document',
        'draft',
        () => expected.hasPublishedVersionDocumentDraftPairs,
      ],
      ['has-published-version-document', 'published', () => expected.hasPublishedPairsPublished],
      ['published-without-draft', 'draft', () => []],
      ['published-without-draft', 'published', () => expected.publishedWithoutDraftPublishedPairs],
      ['published-with-draft', 'draft', () => []],
      ['published-with-draft', 'published', () => expected.hasPublishedPairsPublished],
    ] as const)(
      'GET /api/articles returns exact set for publicationFilter=%s with status=%s',
      async (publicationFilter, status, getExpected) => {
        const rows = await getPfArticlesRest(status, publicationFilter, corpusDocumentIds);
        assertExactRows(rows, getExpected(), status);
      }
    );

    test('inherits published status by default when status is omitted', async () => {
      const rows = await getPfArticlesRest(undefined, 'modified', corpusDocumentIds);
      assertExactRows(rows, expected.modifiedPairs, 'published');
    });

    test('REST draft modified ∪ unmodified = has-published-version (same as document service)', async () => {
      const mod = await getPfArticlesRest('draft', 'modified', corpusDocumentIds);
      const un = await getPfArticlesRest('draft', 'unmodified', corpusDocumentIds);
      const hp = await getPfArticlesRest('draft', 'has-published-version', corpusDocumentIds);
      const modKeys = new Set(mod.map(toPairKey));
      const unKeys = new Set(un.map(toPairKey));
      expect([...modKeys].filter((k) => unKeys.has(k))).toEqual([]);
      expect(sortKeys([...modKeys, ...unKeys])).toEqual(sortKeys(hp.map(toPairKey)));
    });

    describe('baseline vs filtered (must fail if publicationFilter is ignored)', () => {
      test('never-published draft is a strict subset of all drafts in corpus', async () => {
        const baselineRows = await getPfArticlesRest('draft', undefined, corpusDocumentIds);
        const filteredRows = await getPfArticlesRest('draft', 'never-published', corpusDocumentIds);
        expect(filteredRows.length).toBeLessThan(baselineRows.length);
        assertExactRows(filteredRows, expected.neverPublishedPairs, 'draft');
      });

      test('has-published-version published is a strict superset of modified published', async () => {
        const baseline = await getPfArticlesRest('published', undefined, corpusDocumentIds);
        const hp = await getPfArticlesRest('published', 'has-published-version', corpusDocumentIds);
        const mod = await getPfArticlesRest('published', 'modified', corpusDocumentIds);
        expect(baseline.length).toBeGreaterThan(hp.length);
        expect(hp.length).toBeGreaterThan(mod.length);
        assertExactRows(hp, expected.hasPublishedPairsPublished, 'published');
        assertExactRows(mod, expected.modifiedPairs, 'published');
      });

      test('returns 400 for unknown publicationFilter', async () => {
        const res = await rqContent({
          method: 'GET',
          url: '/articles',
          qs: {
            ...buildPublicationFilterRestQs(corpusDocumentIds, undefined, 'draft'),
            publicationFilter: 'not-a-real-filter',
          },
        });
        expect(res.statusCode).toBe(400);
      });
    });
  });
});
