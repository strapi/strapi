import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, scaffoldDependency, stopAllServers } from '@strapi/tests-shared';

import { createClient, setupApp, type Client, type TestApp } from '../../helpers';

let ctx: TestApp;
let rq: Client;

const fieldNames = (type?: { fields?: Array<{ name: string }> }) =>
  (type?.fields ?? []).map(({ name }) => name);

describe('GraphQL and the email plugin', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'graphql-email-templates',
      scaffold(app) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
        scaffoldContentType(app, {
          singularName: 'home-page',
          pluralName: 'home-pages',
          displayName: 'Homepage',
          kind: 'singleType',
          attributes: { title: { type: 'string' } },
        });
      },
      seed: { apiTokens: [{ name: 'full-access', type: 'full-access' }] },
    });

    rq = createClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey });
  });

  afterAll(stopAllServers);

  test('stored email templates are not in the schema', async () => {
    const res = await rq.post('/graphql', {
      body: {
        query: /* GraphQL */ `
          {
            queryType: __type(name: "Query") {
              fields {
                name
              }
            }
            mutationType: __type(name: "Mutation") {
              fields {
                name
              }
            }
          }
        `,
      },
    });

    expect(res.status).toBe(200);
    expect(res.body.errors).toBeUndefined();

    const queries = fieldNames(res.body.data.queryType);
    const mutations = fieldNames(res.body.data.mutationType);

    // The schema is there, and the project's own types are in it
    expect(queries).toContain('homePage');

    for (const name of [...queries, ...mutations]) {
      expect(name).not.toMatch(
        /^(emailTemplate|updateEmailTemplate|deleteEmailTemplate|createEmailTemplate)/
      );
    }
  });
});
