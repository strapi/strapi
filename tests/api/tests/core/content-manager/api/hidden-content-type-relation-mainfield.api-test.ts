import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;
let rqRestricted: Rq;
let article: { documentId: Data.DocumentID };
let globalComponent: { documentId: Data.DocumentID };

const articleModel: ContentTypeDefinition = {
  attributes: {
    title: {
      type: 'string',
    },
  },
  displayName: 'Article',
  singularName: 'article',
  pluralName: 'articles',
  description: '',
  pluginOptions: {
    'content-manager': {
      visible: false,
    },
  },
};

const globalComponentModel: ContentTypeDefinition = {
  attributes: {
    name: {
      type: 'string',
    },
    related_article: {
      type: 'relation',
      relation: 'oneToOne',
      target: 'api::article.article',
    },
  },
  displayName: 'GlobalComponent',
  singularName: 'global-component',
  pluralName: 'global-components',
};

// Can read the global-component but not the hidden article content type
const RESTRICTED = {
  email: 'restricted-hidden-relation@test.com',
  password: 'Testing123!',
  firstname: 'Restricted',
  lastname: 'HiddenRelation',
  roles: ['restricted-hidden-relation'],
};

describe('CM API - relation mainField for hidden content type (#27560)', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-hidden-content-type-relation-mainfield',
      scaffold(app) {
        scaffoldContentType(app, articleModel);
        scaffoldContentType(app, globalComponentModel);
      },
      seed: {
        adminRoles: [
          {
            name: 'restricted-hidden-relation',
            code: 'restricted-hidden-relation',
            description: 'Can read the global-component but not the hidden article content type',
            permissions: [
              {
                action: 'plugin::content-manager.explorer.read',
                subject: 'api::global-component.global-component',
              },
            ],
          },
        ],
        adminUsers: [SUPER_ADMIN, RESTRICTED],
      },
    });
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    rqRestricted = asRq(await createAdminClient(ctx.server, RESTRICTED));

    article = await documents(ctx.server, 'api::article.article', 'create', {
      data: { title: 'Human Readable Article Title' },
      status: 'published',
    });

    globalComponent = await documents(
      ctx.server,
      'api::global-component.global-component',
      'create',
      {
        data: { name: 'GC', related_article: article.documentId },
        status: 'published',
      }
    );
  });

  afterAll(stopAllServers);

  test('super admin sees the mainField for a relation targeting a hidden content type', async () => {
    const res = await rq({
      method: 'GET',
      url: `/content-manager/relations/api::global-component.global-component/${globalComponent.documentId}/related_article`,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.results).toHaveLength(1);
    expect(res.body.results[0]).toEqual(
      expect.objectContaining({
        documentId: article.documentId,
        title: 'Human Readable Article Title',
      })
    );
  });

  test('super admin has explorer.read permission registered for the hidden content type', async () => {
    const { body } = await rq({
      method: 'GET',
      url: '/admin/roles/1/permissions',
    });

    const hasReadPermission = body.data.some(
      (p: { action: string; subject: string | null }) =>
        p.action === 'plugin::content-manager.explorer.read' && p.subject === 'api::article.article'
    );

    expect(hasReadPermission).toBe(true);
  });

  test('restricted user without explicit read on the hidden content type does not see its mainField', async () => {
    const res = await rqRestricted({
      method: 'GET',
      url: `/content-manager/relations/api::global-component.global-component/${globalComponent.documentId}/related_article`,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.results).toHaveLength(1);
    expect(res.body.results[0].documentId).toBe(article.documentId);
    expect(res.body.results[0].title).toBeUndefined();
  });
});
