import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

/**
 * The admin sends a plugin's URL params (`plugins[spaces][space]=fr`) flattened in the query of
 * every content-manager request (`?space=fr`). Core must accept them on every route, leave them
 * to the plugin, and never filter by them. This pins the server behaviour plugins rely on.
 *
 * The document middleware that stands in for the plugin runs in the server
 * (server/plugin-query-params.js).
 */
const ARTICLE: UID.CollectionType = 'api::plugin-param-article.plugin-param-article';
const TAG: UID.CollectionType = 'api::plugin-param-tag.plugin-param-tag';

const tag: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'Plugin param tag',
  singularName: 'plugin-param-tag',
  pluralName: 'plugin-param-tags',
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
  },
};

const article: ContentTypeDefinition = {
  kind: 'collectionType',
  displayName: 'Plugin param article',
  singularName: 'plugin-param-article',
  pluralName: 'plugin-param-articles',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
    tags: { type: 'relation', relation: 'manyToMany', target: TAG },
  },
};

describe('CM API - plugin URL params', () => {
  let ctx: TestApp;
  let rq: Rq;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-plugin-query-params',
      scaffold(app) {
        scaffoldContentType(app, tag);
        scaffoldContentType(app, article);
        scaffoldServerScript(app, path.join(__dirname, 'server/plugin-query-params.js'));
      },
    });
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    // Stands in for a plugin that reads its own param from the request
    await runInServer(ctx.server, 'plugin-query-params', 'setup', { uid: ARTICLE });
  });

  afterAll(stopAllServers);

  test('every route accepts them, hands them to the plugin and does not filter by them', async () => {
    const red = await documents<{ documentId: Data.DocumentID }>(ctx.server, TAG, 'create', {
      data: { name: 'Red' },
    });
    const url = `/content-manager/collection-types/${ARTICLE}`;

    const created = await rq({
      method: 'POST',
      url: `${url}?space=fr`,
      body: { title: 'Hello', tags: { connect: [{ documentId: red.documentId }] } },
    });
    expect(created.statusCode).toBe(201);
    const { documentId } = created.body.data;

    const responses = {
      list: await rq({ method: 'GET', url: `${url}?space=fr` }),
      findOne: await rq({ method: 'GET', url: `${url}/${documentId}?space=fr` }),
      update: await rq({
        method: 'PUT',
        url: `${url}/${documentId}?space=fr`,
        body: { title: 'Hello again' },
      }),
      publish: await rq({
        method: 'POST',
        url: `${url}/${documentId}/actions/publish?space=fr`,
        body: {},
      }),
      availableRelations: await rq({
        method: 'GET',
        url: `/content-manager/relations/${ARTICLE}/tags?space=fr`,
      }),
      // The relations routes do not go through the Document Service: only their status is checked
      existingRelations: await rq({
        method: 'GET',
        url: `/content-manager/relations/${ARTICLE}/${documentId}/tags?space=fr`,
      }),
      // A draft change after the publish, for discard to have something to discard
      updateAfterPublish: await rq({
        method: 'PUT',
        url: `${url}/${documentId}?space=fr`,
        body: { title: 'Hello draft' },
      }),
      discard: await rq({
        method: 'POST',
        url: `${url}/${documentId}/actions/discard?space=fr`,
        body: {},
      }),
      unpublish: await rq({
        method: 'POST',
        url: `${url}/${documentId}/actions/unpublish?space=fr`,
        body: {},
      }),
    };

    for (const [route, res] of Object.entries(responses)) {
      expect({ route, status: res.statusCode }).toEqual({ route, status: 200 });
    }

    // Core does not filter by the param: the entry and its relation are all there
    expect(responses.list.body.results).toHaveLength(1);
    expect(responses.existingRelations.body.results).toHaveLength(1);

    const deleted = await rq({ method: 'DELETE', url: `${url}/${documentId}?space=fr` });
    expect(deleted.statusCode).toBe(200);

    expect(await runInServer(ctx.server, 'plugin-query-params', 'seenByPlugin')).toEqual(
      expect.arrayContaining([
        'create:fr',
        'findMany:fr',
        'findOne:fr',
        'update:fr',
        'publish:fr',
        'discardDraft:fr',
        'unpublish:fr',
        'delete:fr',
      ])
    );
  });
});
