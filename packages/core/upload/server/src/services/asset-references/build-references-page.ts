import type { Data, UID } from '@strapi/types';

type ReferenceStatus = 'published' | 'modified' | 'draft';

/**
 * One entry row (a draft or published version of a document in one locale) that references
 * the asset, directly or through its components.
 */
type ReferencingVersion = {
  contentTypeUid: UID.ContentType;
  id: Data.ID;
  documentId: Data.DocumentID;
  locale: string | null;
  isPublished: boolean;
  /** Whether the locale has a published version, even one that does not use the asset */
  localeHasPublishedVersion: boolean;
  updatedAt: Date | string;
  title: string | null;
  /** Whether the asset sits in a required media attribute of this row */
  requiredField: boolean;
  /** The attributes holding the asset, from the row: `cover`, `seo.image`, `sections`… */
  fields: { path: string; requiredField: boolean }[];
};

type ReferencingDocument = {
  documentId: Data.DocumentID;
  contentType: { uid: UID.ContentType; displayName: string };
  title: string | null;
  status: ReferenceStatus;
  requiredField: boolean;
  versions: { locale: string | null; status: ReferenceStatus }[];
};

type BuildReferencesPageOptions = {
  /** Whether the user can read this version */
  canRead: (version: ReferencingVersion) => boolean;
  defaultLocale: string | null;
  getDisplayName: (uid: UID.ContentType) => string;
  status?: ReferenceStatus;
  search?: string;
  page: number;
  pageSize: number;
};

const STATUS_ORDER: ReferenceStatus[] = ['published', 'modified', 'draft'];

const getLocaleStatus = (rows: ReferencingVersion[]): ReferenceStatus => {
  if (rows.some((row) => row.isPublished)) return 'published';
  return rows.some((row) => row.localeHasPublishedVersion) ? 'modified' : 'draft';
};

const getMostLiveStatus = (statuses: ReferenceStatus[]) =>
  STATUS_ORDER.find((status) => statuses.includes(status)) ?? 'draft';

const groupBy = <T>(items: T[], getKey: (item: T) => string) => {
  const groups = new Map<string, T[]>();

  for (const item of items) {
    const key = getKey(item);
    const group = groups.get(key);

    if (group) {
      group.push(item);
    } else {
      groups.set(key, [item]);
    }
  }

  return groups;
};

const compareLocales = (a: string | null, b: string | null) => (a ?? '').localeCompare(b ?? '');

const toDocument = (
  rows: ReferencingVersion[],
  { defaultLocale, getDisplayName }: BuildReferencesPageOptions
) => {
  const { contentTypeUid, documentId } = rows[0];

  const locales = [...groupBy(rows, (row) => String(row.locale)).values()]
    .map((localeRows) => ({ locale: localeRows[0].locale, rows: localeRows }))
    .sort((a, b) => compareLocales(a.locale, b.locale));

  const versions = locales.map(({ locale, rows: localeRows }) => ({
    locale,
    status: getLocaleStatus(localeRows),
  }));

  const titleLocale = locales.find(({ locale }) => locale === defaultLocale) ?? locales[0];
  // The Content Manager shows the draft, so its title wins over the published one
  const titleRow = titleLocale.rows.find((row) => !row.isPublished) ?? titleLocale.rows[0];

  const document: ReferencingDocument = {
    documentId,
    contentType: { uid: contentTypeUid, displayName: getDisplayName(contentTypeUid) },
    title: titleRow.title,
    status: getMostLiveStatus(versions.map((version) => version.status)),
    requiredField: rows.some((row) => row.requiredField),
    versions,
  };

  const lastUpdate = Math.max(...rows.map((row) => new Date(row.updatedAt).getTime()));

  return { document, lastUpdate };
};

/**
 * Turns the versions referencing one or several assets into the page of documents the admin
 * shows, in this order: group by document → drop what the user cannot read → count → apply
 * `status` and `search` → sort → paginate.
 *
 * Versions the user cannot read are dropped before grouping, so they affect neither the status,
 * title, `requiredField` nor the sort of the document. A document left without any readable
 * version is counted as hidden.
 */
const buildReferencesPage = (
  versions: ReferencingVersion[],
  options: BuildReferencesPageOptions
) => {
  const { canRead, status, search, page, pageSize } = options;

  const documents = [
    ...groupBy(versions, (row) => `${row.contentTypeUid}:${row.documentId}`).values(),
  ];

  const readable = documents
    .map((rows) => rows.filter(canRead))
    .filter((rows) => rows.length > 0)
    .map((rows) => toDocument(rows, options));

  const counts = {
    total: documents.length,
    published: 0,
    modified: 0,
    draft: 0,
    hidden: documents.length - readable.length,
  };

  for (const { document } of readable) {
    counts[document.status] += 1;
  }

  const normalizedSearch = search?.toLowerCase();

  const filtered = readable
    .filter(({ document }) => !status || document.status === status)
    .filter(
      ({ document }) =>
        !normalizedSearch || Boolean(document.title?.toLowerCase().includes(normalizedSearch))
    )
    .sort(
      (a, b) =>
        STATUS_ORDER.indexOf(a.document.status) - STATUS_ORDER.indexOf(b.document.status) ||
        b.lastUpdate - a.lastUpdate ||
        String(a.document.documentId).localeCompare(String(b.document.documentId))
    );

  const start = (page - 1) * pageSize;

  return {
    data: filtered.slice(start, start + pageSize).map(({ document }) => document),
    meta: {
      pagination: {
        page,
        pageSize,
        pageCount: Math.ceil(filtered.length / pageSize),
        total: filtered.length,
      },
      counts,
    },
  };
};

export type {
  ReferenceStatus,
  ReferencingVersion,
  ReferencingDocument,
  BuildReferencesPageOptions,
};
export { buildReferencesPage };
