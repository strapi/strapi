import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

import {
  databaseFromEnv,
  editionFromEnv,
  generateApp,
  queryDb,
  resetDatabase,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  seed,
  seedApp,
  startServer,
  stopAllServers,
  type App,
  type SeedResult,
  type Server,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { adminLogin, port, request, worker } from '../helpers';

const database = databaseFromEnv();

const PASSWORD = 'Testing123!';
const ARTICLE = 'api::article.article';
const AUTHOR = 'api::author.author';
// With i18n, a Content Manager permission without `locales` grants no locale at all.
const READ_ARTICLES = {
  action: 'plugin::content-manager.explorer.read',
  subject: ARTICLE,
  properties: { fields: ['title'], locales: ['en', 'fr'] },
};
// A 1x1 transparent PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

let app: App;
let server: Server;
let seeded: SeedResult;
let fullAccess: string;
let image: string;
// Shell values the test apps must not see (README, Database), set while seedApp runs.
const SHELL_ENV = {
  STRAPI_TEST_AI_PROVIDER: 'fake',
  DATABASE_URL: 'postgres://127.0.0.1:1/elsewhere',
};
let shellEnvDuringSeed: Record<string, string | undefined> = {};

beforeAll(async () => {
  app = await generateApp({ name: `api-seed-${worker}` });
  await resetDatabase(app, database);

  scaffoldContentType(app, {
    singularName: 'article',
    draftAndPublish: true,
    pluginOptions: { i18n: { localized: true } },
    attributes: {
      title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
    },
  });

  // For refs: a media field, and a relation to an earlier entry.
  scaffoldContentType(app, {
    singularName: 'author',
    attributes: {
      name: { type: 'string' },
      photo: { type: 'media', multiple: false, allowedTypes: ['images'] },
      mentor: { type: 'relation', relation: 'oneToOne', target: 'api::author.author' },
    },
  });

  // Captures the events the review-workflows service emits.
  scaffoldServerScript(app, path.join(__dirname, 'server/workflow-events.js'));

  image = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'seed-media-')), 'pixel.png');
  fs.writeFileSync(image, PNG);

  // Before boot, in one Strapi load. With the shell values above reaching the seed process,
  // CE refuses the fake AI provider and a database server run connects to DATABASE_URL.
  for (const [key, value] of Object.entries(SHELL_ENV)) {
    vi.stubEnv(key, value);
  }
  shellEnvDuringSeed = {
    STRAPI_TEST_AI_PROVIDER: process.env.STRAPI_TEST_AI_PROVIDER,
    DATABASE_URL: process.env.DATABASE_URL,
  };
  try {
    // No { database }: seedApp seeds the run's database by default, like startServer.
    seeded = await seedApp(app, {
      locales: [{ code: 'fr', name: 'French (fr)' }],
      adminRoles: [
        { name: 'Article reader', code: 'article-reader', permissions: [READ_ARTICLES] },
      ],
      adminUsers: [
        {
          email: 'admin@test.io',
          password: PASSWORD,
          firstname: 'Super',
          lastname: 'Admin',
          roles: ['strapi-super-admin'],
        },
        {
          email: 'reader@test.io',
          password: PASSWORD,
          firstname: 'Article',
          lastname: 'Reader',
          roles: ['article-reader'],
        },
      ],
      users: [{ username: 'jane', email: 'jane@test.io', password: PASSWORD }],
      media: [{ file: image, alternativeText: 'A pixel' }],
      entries: [
        { uid: ARTICLE, data: { title: 'Hello' }, status: 'published' },
        { uid: ARTICLE, data: { title: 'Bonjour' }, locale: 'fr', status: 'published' },
      ],
      apiTokens: [
        { name: 'full', type: 'full-access' },
        { kind: 'admin', name: 'reader', owner: 'admin@test.io', permissions: [READ_ARTICLES] },
        {
          kind: 'admin',
          name: 'owned by the reader',
          owner: 'reader@test.io',
          permissions: [READ_ARTICLES],
        },
      ],
    });
  } finally {
    vi.unstubAllEnvs();
  }
  fullAccess = seeded.apiTokens[0].accessKey;

  server = await startServer(app, { port, database });
});

afterAll(async () => {
  await stopAllServers();
});

describe('seedApp, before boot', () => {
  test('returns what it created', () => {
    expect(seeded.locales).toEqual([expect.objectContaining({ code: 'fr' })]);
    expect(seeded.adminRoles).toEqual([expect.objectContaining({ code: 'article-reader' })]);
    expect(seeded.adminUsers.map((user) => user.email)).toEqual([
      'admin@test.io',
      'reader@test.io',
    ]);
    expect(seeded.entries).toHaveLength(2);
    expect(seeded.entries[0].documentId).toEqual(expect.any(String));
    expect(seeded.apiTokens.map((token) => token.accessKey)).toEqual([
      expect.any(String),
      expect.any(String),
      expect.any(String),
    ]);
  });

  test('locales', async () => {
    const res = await request(server, '/api/i18n/locales', { token: fullAccess });
    expect(res.body.map((locale: { code: string }) => locale.code).sort()).toEqual(['en', 'fr']);
  });

  test('admin roles with their permissions, and admin users', async () => {
    const reader = await adminLogin(server, 'reader@test.io', PASSWORD);

    const articles = await request(server, `/content-manager/collection-types/${ARTICLE}`, {
      token: reader,
    });
    expect(articles.status).toBe(200);
    expect(articles.body.results).toEqual([expect.objectContaining({ title: 'Hello' })]);

    const users = await request(server, '/admin/users', { token: reader });
    expect(users.status).toBe(403);
  });

  test('admin users are registered, with no pending invitation', async () => {
    const users = await queryDb<Array<{ registrationToken: string | null }>>(
      server,
      'admin::user',
      'findMany',
      { select: ['registrationToken'] }
    );
    expect(users.map((user) => user.registrationToken)).toEqual([null, null]);
  });

  test('end users', async () => {
    const res = await request(server, '/api/auth/local', {
      method: 'POST',
      body: { identifier: 'jane@test.io', password: PASSWORD },
    });
    expect(res.status).toBe(200);
    expect(res.body.jwt).toEqual(expect.any(String));
  });

  test('media', async () => {
    const res = await request(server, '/api/upload/files', { token: fullAccess });
    expect(res.body).toEqual([
      expect.objectContaining({ name: 'pixel.png', alternativeText: 'A pixel', mime: 'image/png' }),
    ]);

    const file = await fetch(`${server.url}${res.body[0].url}`);
    expect(file.status).toBe(200);
  });

  test('entries, per locale and status', async () => {
    const en = await request(server, '/api/articles', { token: fullAccess });
    expect(en.body.data).toEqual([expect.objectContaining({ title: 'Hello', locale: 'en' })]);

    const fr = await request(server, '/api/articles?locale=fr', { token: fullAccess });
    expect(fr.body.data).toEqual([expect.objectContaining({ title: 'Bonjour', locale: 'fr' })]);
  });

  test('admin tokens, within their permissions', async () => {
    const token = seeded.apiTokens[1].accessKey;

    const articles = await request(server, `/content-manager/collection-types/${ARTICLE}`, {
      token,
    });
    expect(articles.status).toBe(200);

    const users = await request(server, '/admin/users', { token });
    expect(users.status).toBe(403);
  });

  test("admin tokens, within their owner's permissions", async () => {
    // The reader's own token: what the reader has works.
    const token = seeded.apiTokens[2].accessKey;
    const articles = await request(server, `/content-manager/collection-types/${ARTICLE}`, {
      token,
    });
    expect(articles.status).toBe(200);

    // A token that asks for more than the reader has is rejected.
    await expect(
      seed(server, {
        apiTokens: [
          {
            kind: 'admin',
            name: 'more than the reader',
            owner: 'reader@test.io',
            permissions: [READ_ARTICLES, { action: 'admin::users.read' }],
          },
        ],
      })
    ).rejects.toThrow('Cannot assign admin permissions that exceed your own');
  });

  test('runs with the env the server gets, not the shell values the server ignores', () => {
    // The seeding in beforeAll succeeded with these values in process.env.
    expect(shellEnvDuringSeed).toEqual(SHELL_ENV);
    expect(seeded.adminUsers).toHaveLength(2);
  });
});

describe('seed, in the running server', () => {
  test('adds data without a restart', async () => {
    const { bootId } = (await request(server, '/api/tests/boot')).body;

    const { entries } = await seed(server, {
      entries: [{ uid: ARTICLE, data: { title: 'Live' }, status: 'published' }],
    });

    const res = await request(server, `/api/articles/${entries[0].documentId}`, {
      token: fullAccess,
    });
    expect(res.body.data).toMatchObject({ title: 'Live' });
    expect((await request(server, '/api/tests/boot')).body.bootId).toBe(bootId);
  });

  test('entries point to media and earlier entries by ref', async () => {
    const result = await seed(server, {
      media: [{ file: image, name: 'mentor.png', ref: 'mentor-photo' }],
      entries: [
        { uid: AUTHOR, data: { name: 'Mentor', photo: { $ref: 'mentor-photo' } }, ref: 'mentor' },
        { uid: AUTHOR, data: { name: 'Mentee', mentor: { $ref: 'mentor' } }, ref: 'mentee' },
      ],
    });
    expect(result.media).toEqual([expect.objectContaining({ ref: 'mentor-photo' })]);
    expect(result.entries.map((entry) => entry.ref)).toEqual(['mentor', 'mentee']);

    const [mentor, mentee] = result.entries;
    const res = await request(server, `/api/authors/${mentee.documentId}?populate=mentor`, {
      token: fullAccess,
    });
    expect(res.body.data.mentor).toMatchObject({ documentId: mentor.documentId, name: 'Mentor' });

    const photo = await request(server, `/api/authors/${mentor.documentId}?populate=photo`, {
      token: fullAccess,
    });
    expect(photo.body.data.photo).toMatchObject({ id: result.media[0].id, name: 'mentor.png' });
  });

  test('a ref must be known and unique in the plan', async () => {
    await expect(
      seed(server, { entries: [{ uid: AUTHOR, data: { mentor: { $ref: 'nobody' } } }] })
    ).rejects.toThrow('Unknown ref "nobody"');
    await expect(
      seed(server, {
        entries: [
          { uid: AUTHOR, data: { name: 'A' }, ref: 'same' },
          { uid: AUTHOR, data: { name: 'B' }, ref: 'same' },
        ],
      })
    ).rejects.toThrow('Duplicate ref "same"');
  });

  test('a mistake in the plan fails with its cause', async () => {
    await expect(seed(server, { nope: [] } as never)).rejects.toThrow('Unknown seed steps: nope');
    await expect(
      seed(server, {
        adminUsers: [
          {
            email: 'x@test.io',
            password: PASSWORD,
            firstname: 'X',
            lastname: 'X',
            roles: ['nope'],
          },
        ],
      })
    ).rejects.toThrow('Unknown admin role "nope"');
    await expect(seed(server, { entries: [{ uid: 'api::nope.nope', data: {} }] })).rejects.toThrow(
      'Unknown content type "api::nope.nope"'
    );
  });
});

type StagedEntry = { name?: string; title?: string; strapi_stage: { name: string } | null };

describeIfFeature(
  'review-workflows',
  () => server,
  'seed review workflows',
  () => {
    test('points the Default workflow to content types, at its first stage', async () => {
      const {
        entries: [before],
      } = await seed(server, { entries: [{ uid: AUTHOR, data: { name: 'Before' } }] });

      const { reviewWorkflows } = await seed(server, {
        reviewWorkflows: [{ name: 'Default', contentTypes: [AUTHOR] }],
      });
      const [{ name, stages }] = reviewWorkflows;
      expect(name).toBe('Default');
      const firstStage = stages[0].name;

      // An entry that exists moves to the first stage, an entry seeded after starts there.
      const {
        entries: [after],
      } = await seed(server, { entries: [{ uid: AUTHOR, data: { name: 'After' } }] });
      const authors = await queryDb<StagedEntry[]>(server, AUTHOR, 'findMany', {
        where: { documentId: { $in: [before.documentId, after.documentId] } },
        populate: ['strapi_stage'],
      });
      expect(
        Object.fromEntries(authors.map((author) => [author.name, author.strapi_stage?.name]))
      ).toEqual({ Before: firstStage, After: firstStage });
    });

    test('creates a workflow with its stages and the stage required to publish', async () => {
      const { reviewWorkflows } = await seed(server, {
        reviewWorkflows: [
          {
            name: 'Articles',
            contentTypes: [ARTICLE],
            stages: [{ name: 'Draft', color: '#4945FF' }, { name: 'Done' }],
            stageRequiredToPublish: 'Done',
          },
        ],
      });
      expect(reviewWorkflows[0].stages.map((stage) => stage.name)).toEqual(['Draft', 'Done']);

      const workflow = await queryDb<{
        contentTypes: string[];
        stageRequiredToPublish: { name: string };
      }>(server, 'plugin::review-workflows.workflow', 'findOne', {
        where: { id: reviewWorkflows[0].id },
        populate: ['stageRequiredToPublish'],
      });
      expect(workflow.contentTypes).toEqual([ARTICLE]);
      expect(workflow.stageRequiredToPublish.name).toBe('Done');
    });

    test('a workflow is either changed or created, never both', async () => {
      await expect(
        seed(server, { reviewWorkflows: [{ name: 'Default', stages: [{ name: 'One' }] }] })
      ).rejects.toThrow('Workflow "Default" exists');
      await expect(seed(server, { reviewWorkflows: [{ name: 'Nope' }] })).rejects.toThrow(
        'Workflow "Nope" doesn\'t exist'
      );
    });

    test('fails on content types it cannot assign, and on a missing list', async () => {
      await expect(
        seed(server, {
          reviewWorkflows: [{ name: 'Default', contentTypes: ['api::nope.nope'] }],
        })
      ).rejects.toThrow('unknown content type "api::nope.nope"');
      await expect(
        seed(server, {
          reviewWorkflows: [{ name: 'Default', contentTypes: ['plugin::upload.file'] }],
        })
      ).rejects.toThrow('"plugin::upload.file" has no review workflow stage');
      await expect(seed(server, { reviewWorkflows: [{ name: 'Default' }] })).rejects.toThrow(
        'Workflow "Default" exists: give its content types'
      );
    });

    test('fails on a stage color that is not hex, as the admin does', async () => {
      await expect(
        seed(server, {
          reviewWorkflows: [{ name: 'Colors', stages: [{ name: 'Blue', color: 'Blue' }] }],
        })
      ).rejects.toThrow('Workflow "Colors": stage "Blue" has color "Blue", not a hex color');
      const workflows = await queryDb<unknown[]>(
        server,
        'plugin::review-workflows.workflow',
        'findMany',
        { where: { name: 'Colors' } }
      );
      expect(workflows).toEqual([]);
    });

    // The service reports what an update changes by comparing the workflow it is given with the
    // updated one: both need their stage permissions, or it reports changes that didn't happen.
    test('changing the content types of a workflow with stage permissions reports no stage change', async () => {
      const {
        reviewWorkflows: [gated],
      } = await seed(server, {
        reviewWorkflows: [{ name: 'Gated', stages: [{ name: 'Open' }, { name: 'Closed' }] }],
      });
      const permission = await queryDb<{ id: number }>(server, 'admin::permission', 'create', {
        data: {
          action: 'admin::review-workflows.stage.transition',
          actionParameters: { from: gated.stages[0].id },
          role: seeded.adminRoles[0].id,
          conditions: [],
        },
      });
      await queryDb(server, 'plugin::review-workflows.workflow-stage', 'update', {
        where: { id: gated.stages[0].id },
        data: { permissions: [permission.id] },
      });

      await seed(server, { reviewWorkflows: [{ name: 'Gated', contentTypes: [AUTHOR] }] });

      const changes = await runInServer<object[]>(server, 'workflow-events', 'workflowChanges', {
        workflowId: gated.id,
      });
      expect(changes.map((change) => Object.keys(change))).toEqual([['contentTypes']]);
    });
  }
);

describe.skipIf(editionFromEnv() === 'ee')('seed review workflows, in CE', () => {
  test('fails: CE has no review workflows', async () => {
    await expect(
      seed(server, { reviewWorkflows: [{ name: 'Default', contentTypes: [AUTHOR] }] })
    ).rejects.toThrow('Review workflows need an EE instance');
  });
});
