import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { setupApp, type TestApp } from '../../helpers';

const PROJECT_UID = 'api::email-template.email-template';
const PLUGIN_UID = 'plugin::email.template';

// A project's own `api::email-template` type has the table `email_templates`. The email plugin's
// stored templates must live in another table, or the two would be one table and Strapi would not start.
describe('Email templates next to a project content type of the same name', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'email-template-table',
      scaffold(app) {
        scaffoldContentType(app, {
          singularName: 'email-template',
          pluralName: 'email-templates',
          displayName: 'Email template',
          attributes: { title: { type: 'string' } },
        });
        scaffoldServerScript(app, path.join(__dirname, 'server/template-tables.js'));
      },
    });
  });

  afterAll(stopAllServers);

  test('Strapi starts with both content types in separate tables', async () => {
    const tables = await runInServer<Record<string, { collectionName: string; tableName: string }>>(
      ctx.server,
      'template-tables',
      'tables',
      { uids: [PROJECT_UID, PLUGIN_UID] }
    );

    expect(tables[PROJECT_UID].collectionName).toBe('email_templates');
    expect(tables[PLUGIN_UID].collectionName).toBe('strapi_email_templates');

    expect(tables[PROJECT_UID].tableName).toBe('email_templates');
    expect(tables[PLUGIN_UID].tableName).toBe('strapi_email_templates');

    await expect(queryDb(ctx.server, PROJECT_UID, 'count')).resolves.toBe(0);
    await expect(queryDb(ctx.server, PLUGIN_UID, 'count')).resolves.toBeGreaterThanOrEqual(0);
  });
});
