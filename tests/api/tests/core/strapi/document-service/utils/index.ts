import {
  queryDb,
  scaffoldComponent,
  scaffoldContentType,
  type App,
  type ComponentDefinition,
  type ContentTypeDefinition,
  type SeedPlan,
  type Server,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { SUPER_ADMIN, setupApp, type TestApp } from '../../../../helpers';
import { scaffoldDatabaseReset } from '../../utils/db-reset';
import {
  createFixtures,
  sanitizeFixtures,
  scaffoldFixtures,
  type Fixture,
} from '../../utils/fixtures';

export const AUTHOR_UID: UID.ContentType = 'api::author.author';
export const ARTICLE_UID: UID.ContentType = 'api::article.article';
export const CATEGORY_UID: UID.ContentType = 'api::category.category';

type FixtureInput = Record<string, unknown>;

/** What `createTestSetup` of the old suite built: schemas, locales, then fixtures in order. */
export interface Resources {
  contentTypes: ContentTypeDefinition[];
  components: ComponentDefinition[];
  locales: Array<{ code: string; name: string }>;
  /** By model name. Entries given as a function get the rows of the models before them. */
  fixtures: Array<{
    model: string;
    uid: UID.ContentType;
    entries: FixtureInput[] | ((fixtures: Record<string, Fixture[]>) => FixtureInput[]);
  }>;
}

export interface DocumentServiceApp extends TestApp {
  /** The fixture rows as the content API outputs them, by model name (`testUtils.data`). */
  data: Record<string, Fixture[]>;
  /** Access key of the seeded full-access API token. */
  token: string;
}

/**
 * The app of a document-service test file, with the resources' schemas and fixtures, the super
 * admin (the fixtures' `createdBy: 1`) and a full-access API token. It scaffolds the fixtures and
 * db-reset server scripts (`createTestInTransaction`).
 */
export const setupDocumentServiceApp = async ({
  name,
  resources,
  scaffold,
  seed = {},
}: {
  name: string;
  resources: Resources;
  scaffold?: (app: App) => void;
  seed?: Omit<SeedPlan, 'locales'>;
}): Promise<DocumentServiceApp> => {
  const ctx = await setupApp({
    name,
    scaffold(app) {
      scaffoldFixtures(app);
      scaffoldDatabaseReset(app);
      resources.components.forEach((component) => scaffoldComponent(app, component));
      resources.contentTypes.forEach((contentType) => scaffoldContentType(app, contentType));
      scaffold?.(app);
    },
    seed: {
      adminUsers: [SUPER_ADMIN],
      apiTokens: [{ name: 'full-access', type: 'full-access' }],
      ...seed,
      locales: resources.locales,
    },
  });

  const rows: Record<string, Fixture[]> = {};
  const data: Record<string, Fixture[]> = {};
  for (const { model, uid, entries } of resources.fixtures) {
    rows[model] = await createFixtures(
      ctx.server,
      uid,
      typeof entries === 'function' ? entries(rows) : entries
    );
    data[model] = await sanitizeFixtures(ctx.server, uid, rows[model]);
  }

  const token = ctx.seeded.apiTokens.find(({ name: tokenName }) => tokenName === 'full-access');

  return { ...ctx, data, token: token?.accessKey ?? '' };
};

/** The database lookups of the old `document-service/utils`, on the file's server. */
export const createDbHelpers = (getServer: () => Server) => {
  const findArticleDb = (where: Record<string, unknown>, populate?: unknown) =>
    queryDb<Fixture | null>(getServer(), ARTICLE_UID, 'findOne', { where, populate });

  const findArticlesDb = (where: Record<string, unknown>) =>
    queryDb<Fixture[]>(getServer(), ARTICLE_UID, 'findMany', { where });

  const findPublishedArticlesDb = (documentId: Data.DocumentID) =>
    findArticlesDb({ documentId, publishedAt: { $notNull: true } });

  const findAuthorDb = (where: Record<string, unknown>) =>
    queryDb<Fixture | null>(getServer(), AUTHOR_UID, 'findOne', { where });

  const findAuthorsDb = (where: Record<string, unknown>) =>
    queryDb<Fixture[]>(getServer(), AUTHOR_UID, 'findMany', { where });

  const findPublishedAuthorsDb = (documentId: Data.DocumentID) =>
    findAuthorsDb({ documentId, publishedAt: { $notNull: true } });

  return {
    findArticleDb,
    findArticlesDb,
    findPublishedArticlesDb,
    findAuthorDb,
    findAuthorsDb,
    findPublishedAuthorsDb,
  };
};
