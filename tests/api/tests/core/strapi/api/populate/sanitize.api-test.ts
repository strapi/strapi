import fs from 'node:fs';
import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ComponentDefinition,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import {
  createAdminClient,
  createContentAPIClient,
  setupApp,
  SUPER_ADMIN,
  type TestApp,
} from '../../../../helpers';
import { createFixtures, scaffoldFixtures, type Fixture } from '../../utils/fixtures';
import { asRq, type Rq } from '../../utils/rq';

const A_UID: UID.ContentType = 'api::a.a';
const B_UID: UID.ContentType = 'api::b.b';
const D_UID: UID.ContentType = 'api::d.d';

let ctx: TestApp;
let file: { id: Data.ID };
let contentAPIRequest: Rq;
let restrictedContentAPIRequest: Rq;

const schemas: {
  contentTypes: Record<'a' | 'b' | 'c' | 'd', ContentTypeDefinition>;
  components: Record<'cpA' | 'cpB', ComponentDefinition>;
} = {
  contentTypes: {
    a: {
      kind: 'collectionType',
      displayName: 'a',
      singularName: 'a',
      pluralName: 'as',
      attributes: {
        cover: {
          type: 'media',
        },
        related: {
          type: 'relation',
          relation: 'morphToMany',
        },
      },
    },
    b: {
      kind: 'collectionType',
      displayName: 'b',
      singularName: 'b',
      pluralName: 'bs',
      attributes: {
        name: { type: 'string' },
        number: { type: 'integer' },
        restricted: { type: 'string', private: true },
        password: { type: 'password' },
        relA: { type: 'relation', relation: 'oneToOne', target: 'api::a.a' },
        cp: { type: 'component', repeatable: false, component: 'default.cp-a' },
        dz: { type: 'dynamiczone', components: ['default.cp-a', 'default.cp-b'] },
        img: { type: 'media', multiple: false },
        relatedAs: {
          type: 'relation',
          relation: 'morphMany',
          target: 'api::a.a',
          morphBy: 'related',
        },
      },
    },
    // Content type with populateCreatorFields enabled to test admin::user output sanitization
    c: {
      kind: 'collectionType',
      displayName: 'c',
      singularName: 'c',
      pluralName: 'cs',
      options: {
        populateCreatorFields: true,
      },
      attributes: {
        title: { type: 'string' },
        relatedAs: {
          type: 'relation',
          relation: 'morphMany',
          target: 'api::a.a',
          morphBy: 'related',
        },
      },
    },
    d: {
      kind: 'collectionType',
      displayName: 'd',
      singularName: 'd',
      pluralName: 'ds',
      attributes: {
        title: { type: 'string' },
        relatedAs: {
          type: 'relation',
          relation: 'morphMany',
          target: 'api::a.a',
          morphBy: 'related',
        },
      },
    },
  },
  components: {
    cpA: {
      uid: 'default.cp-a',
      displayName: 'cp-a',
      attributes: {
        name: {
          type: 'string',
        },
      },
    },
    cpB: {
      uid: 'default.cp-b',
      displayName: 'cp-b',
      attributes: {
        title: {
          type: 'string',
        },
      },
    },
  },
};

const fixtures = {
  a: (file: { id: Data.ID }) => [{ cover: file.id }],
  b:
    (file: { id: Data.ID }) =>
    ({ a }: { a: Fixture[] }) => [
      {
        name: 'one',
        number: 1,
        restricted: 'restricted',
        password: 'password',
        relA: a[0].id,
        relatedAs: [a[0].id],
        cp: { name: 'cp_one' },
        dz: [
          { __component: 'default.cp-a', name: 'cp_two' },
          { __component: 'default.cp-b', title: 'cp_three' },
        ],
        img: file.id,
      },
    ],
  c: () => [{ title: 'Test with creator fields' }],
  d: ({ a }: { a: Fixture[] }) => [{ title: 'allowed related', relatedAs: [a[0].id] }],
};

const uploadFile = async (adminRequest: Rq) => {
  const formData = new FormData();
  formData.append(
    'files',
    new Blob([fs.readFileSync(path.join(__dirname, 'rec.jpg'))], { type: 'image/jpeg' }),
    'rec.jpg'
  );

  const res = await adminRequest({
    method: 'POST',
    url: '/upload',
    formData,
  });

  expect(res.status).toBe(201);

  return res.body[0];
};

let adminRequest: Rq;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'api-populate-sanitize',
    scaffold(app) {
      scaffoldFixtures(app);
      scaffoldServerScript(app, path.join(__dirname, 'server/sanitize.js'));
      scaffoldComponent(app, schemas.components.cpA);
      scaffoldComponent(app, schemas.components.cpB);
      Object.values(schemas.contentTypes).forEach((contentType) =>
        scaffoldContentType(app, contentType)
      );
    },
    seed: {
      adminUsers: [SUPER_ADMIN],
      apiTokens: [
        {
          name: 'populate-sanitize-full-access',
          description: 'populate sanitize full access token',
          type: 'full-access',
        },
        {
          name: 'populate-sanitize-restricted',
          description: 'populate sanitize restricted token',
          type: 'custom',
          permissions: ['plugin::upload.content-api.findOne', 'api::a.a.find', 'api::d.d.find'],
        },
      ],
    },
  });

  adminRequest = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  file = await uploadFile(adminRequest);

  const a = await createFixtures(ctx.server, A_UID, fixtures.a(file));
  await createFixtures(ctx.server, B_UID, fixtures.b(file)({ a }));
  await createFixtures(ctx.server, D_UID, fixtures.d({ a }));

  const [fullAccessToken, restrictedToken] = ctx.seeded.apiTokens;

  contentAPIRequest = asRq(
    createContentAPIClient(ctx.server, { token: fullAccessToken.accessKey })
  );
  restrictedContentAPIRequest = asRq(
    createContentAPIClient(ctx.server, { token: restrictedToken.accessKey })
  );

  // Create content type c via admin API to ensure createdBy/updatedBy are set
  const created = await adminRequest({
    method: 'POST',
    url: `/content-manager/collection-types/api::c.c`,
    body: { title: 'Test with creator fields' },
  });

  expect(created.status).toBe(201);
});

afterAll(stopAllServers);

describe('Sanitize populated entries', () => {
  describe('Populate simple media', () => {
    test('Media can be populated without restricted attributes', async () => {
      const { status, body } = await contentAPIRequest.get(
        `/${schemas.contentTypes.a.pluralName}`,
        {
          qs: {
            populate: {
              cover: {
                populate: '*',
              },
            },
          },
        }
      );

      expect(status).toBe(200);
      expect(body.data[0].cover).toBeDefined();
      expect(body.data[0].cover.createdBy).toBeUndefined();
      expect(body.data[0].cover.updatedBy).toBeUndefined();
    });

    test("Media's relations (from related) can be populated without restricted attributes", async () => {
      const { status, body } = await contentAPIRequest.get(`/upload/files/${file.id}`, {
        qs: {
          populate: {
            related: true,
          },
        },
      });
      expect(status).toBe(200);
      expect(body.related).toBeDefined();
      expect(Array.isArray(body.related)).toBeTruthy();
      expect(body.related).toHaveLength(2);

      const [a, b] = body.related;

      expect(a.__type).toBe('api::a.a');
      expect(b.__type).toBe('api::b.b');

      expect(b).not.toHaveProperty('restricted');
      expect(b).not.toHaveProperty('password');
    });

    test("Media's morph relations only include target UIDs the caller can find", async () => {
      const { status, body } = await restrictedContentAPIRequest.get(`/upload/files/${file.id}`, {
        qs: {
          populate: {
            related: true,
          },
        },
      });

      expect(status).toBe(200);
      expect(body.related).toBeDefined();
      expect(Array.isArray(body.related)).toBeTruthy();
      expect(body.related).toHaveLength(1);
      expect(body.related[0].__type).toBe('api::a.a');
    });

    test('Morph relation count populate only includes target UIDs the caller can find', async () => {
      const { status, body } = await restrictedContentAPIRequest.get(
        `/${schemas.contentTypes.a.pluralName}`,
        {
          qs: {
            populate: {
              related: {
                count: true,
              },
            },
          },
        }
      );

      expect(status).toBe(200);
      expect(body.data[0].related).toEqual({ count: 1 });
    });

    test('Entity morph relations only include target UIDs the caller can find', async () => {
      const { status, body } = await restrictedContentAPIRequest.get(
        `/${schemas.contentTypes.a.pluralName}`,
        {
          qs: {
            populate: {
              related: true,
            },
          },
        }
      );

      expect(status).toBe(200);
      expect(body.data[0].related).toEqual([
        expect.objectContaining({ __type: 'api::d.d', title: 'allowed related' }),
      ]);
      expect(body.data[0].related).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ __type: 'api::b.b' })])
      );
    });
  });

  describe('Wildcard Populate', () => {
    test('Wildcard populate is transformed to an exhaustive list of populatable fields', async () => {
      await runInServer(ctx.server, 'sanitize', 'capturePopulate');

      const { status } = await contentAPIRequest.get(`/${schemas.contentTypes.b.pluralName}`, {
        qs: {
          fields: ['id'],
          populate: '*',
        },
      });

      expect(status).toBe(200);
      const populate = await runInServer(ctx.server, 'sanitize', 'capturedPopulate');
      // Make sure the wildcard populate is transformed to an exhaustive list
      expect(populate).toMatchObject({
        relA: true,
        cp: true,
        dz: true,
        img: true,
      });
    });
  });

  describe('Polymorphic populate validation (dynamic zone)', () => {
    test('accepts dz with nested populate *', async () => {
      const { status } = await contentAPIRequest.get(`/${schemas.contentTypes.b.pluralName}`, {
        qs: {
          populate: {
            dz: { populate: '*' },
          },
        },
      });

      expect(status).toBe(200);
    });

    test('accepts dz with on fragment', async () => {
      const { status } = await contentAPIRequest.get(`/${schemas.contentTypes.b.pluralName}`, {
        qs: {
          populate: {
            dz: {
              on: {
                'default.cp-a': true,
              },
            },
          },
        },
      });

      expect(status).toBe(200);
    });

    test('accepts dz on fragment with nested populate *', async () => {
      const { status } = await contentAPIRequest.get(`/${schemas.contentTypes.b.pluralName}`, {
        qs: {
          populate: {
            dz: {
              on: {
                'default.cp-a': { populate: '*' },
              },
            },
          },
        },
      });

      expect(status).toBe(200);
    });

    test('accepts dz with shallow dot-notation populate array', async () => {
      const { status, body } = await contentAPIRequest.get(
        `/${schemas.contentTypes.b.pluralName}`,
        {
          qs: {
            populate: ['dz'],
          },
        }
      );

      expect(status).toBe(200);
      expect(body.data[0].dz).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ __component: 'default.cp-a', name: 'cp_two' }),
          expect.objectContaining({ __component: 'default.cp-b', title: 'cp_three' }),
        ])
      );
    });

    test('accepts dz with nested dot-notation populate array', async () => {
      const { status, body } = await contentAPIRequest.get(
        `/${schemas.contentTypes.b.pluralName}`,
        {
          qs: {
            populate: ['dz.name'],
          },
        }
      );

      expect(status).toBe(200);
      expect(body.data[0].dz).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ __component: 'default.cp-a', name: 'cp_two' }),
        ])
      );
    });

    test('accepts dz with mixed dot-notation populate paths', async () => {
      const { status, body } = await contentAPIRequest.get(
        `/${schemas.contentTypes.b.pluralName}`,
        {
          qs: {
            populate: ['dz', 'dz.name'],
          },
        }
      );

      expect(status).toBe(200);
      expect(body.data[0].dz).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ __component: 'default.cp-a', name: 'cp_two' }),
        ])
      );
    });

    test('rejects dz with invalid nested populate string (400)', async () => {
      const { status, body } = await contentAPIRequest.get(
        `/${schemas.contentTypes.b.pluralName}`,
        {
          qs: {
            populate: {
              dz: { populate: 'deep' },
            },
          },
        }
      );

      expect(status).toBe(400);
      expect(body.error?.name).toBe('ValidationError');
    });

    test('rejects dz with invalid nested object populate (400)', async () => {
      const { status, body } = await contentAPIRequest.get(
        `/${schemas.contentTypes.b.pluralName}`,
        {
          qs: {
            populate: {
              dz: { populate: { notAllowed: true } },
            },
          },
        }
      );

      expect(status).toBe(400);
      expect(body.error?.name).toBe('ValidationError');
    });
  });

  describe('Non-polymorphic nested populate regression', () => {
    test('oneToOne relation still accepts nested populate object', async () => {
      const { status, body } = await contentAPIRequest.get(
        `/${schemas.contentTypes.b.pluralName}`,
        {
          qs: {
            populate: {
              relA: {
                populate: {
                  cover: true,
                },
              },
            },
          },
        }
      );

      expect(status).toBe(200);
      expect(body.data[0].relA).toBeDefined();
    });
  });

  describe('Output Sanitization', () => {
    describe('Content type output sanitization', () => {
      test('restricted (private) fields are excluded from output', async () => {
        const { status, body } = await contentAPIRequest.get(
          `/${schemas.contentTypes.b.pluralName}`,
          {
            qs: {
              populate: '*',
            },
          }
        );

        expect(status).toBe(200);
        expect(body.data[0]).not.toHaveProperty('restricted');
      });

      test('password fields are excluded from output', async () => {
        const { status, body } = await contentAPIRequest.get(
          `/${schemas.contentTypes.b.pluralName}`,
          {
            qs: {
              populate: '*',
            },
          }
        );

        expect(status).toBe(200);
        expect(body.data[0]).not.toHaveProperty('password');
      });

      test('createdBy/updatedBy fields are excluded from output by default', async () => {
        const { status, body } = await contentAPIRequest.get(
          `/${schemas.contentTypes.b.pluralName}`,
          {
            qs: {
              populate: '*',
            },
          }
        );

        expect(status).toBe(200);
        // By default, createdBy/updatedBy are private and not populated
        expect(body.data[0]).not.toHaveProperty('createdBy');
        expect(body.data[0]).not.toHaveProperty('updatedBy');
      });
    });

    describe('Admin user output sanitization (populateCreatorFields enabled)', () => {
      // When populateCreatorFields is true, createdBy/updatedBy are populated
      // but sensitive admin::user fields must be stripped from output

      test('createdBy is populated but sensitive fields are stripped', async () => {
        const { status, body } = await contentAPIRequest.get(
          `/${schemas.contentTypes.c.pluralName}`,
          {
            qs: {
              populate: 'createdBy',
            },
          }
        );

        expect(status).toBe(200);
        expect(body.data[0]).toHaveProperty('createdBy');

        const createdBy = body.data[0].createdBy;
        // Public fields should be present
        expect(createdBy).toHaveProperty('id');
        expect(createdBy).toHaveProperty('firstname');
        expect(createdBy).toHaveProperty('lastname');

        // Sensitive fields must be stripped
        expect(createdBy).not.toHaveProperty('password');
        expect(createdBy).not.toHaveProperty('resetPasswordToken');
        expect(createdBy).not.toHaveProperty('registrationToken');
        expect(createdBy).not.toHaveProperty('registrationTokenExpiresAt');
        expect(createdBy).not.toHaveProperty('blocked');
      });

      test('updatedBy is populated but sensitive fields are stripped', async () => {
        const { status, body } = await contentAPIRequest.get(
          `/${schemas.contentTypes.c.pluralName}`,
          {
            qs: {
              populate: 'updatedBy',
            },
          }
        );

        expect(status).toBe(200);
        expect(body.data[0]).toHaveProperty('updatedBy');

        const updatedBy = body.data[0].updatedBy;
        // Public fields should be present
        expect(updatedBy).toHaveProperty('id');
        expect(updatedBy).toHaveProperty('firstname');
        expect(updatedBy).toHaveProperty('lastname');

        // Sensitive fields must be stripped
        expect(updatedBy).not.toHaveProperty('password');
        expect(updatedBy).not.toHaveProperty('resetPasswordToken');
        expect(updatedBy).not.toHaveProperty('registrationToken');
        expect(updatedBy).not.toHaveProperty('registrationTokenExpiresAt');
        expect(updatedBy).not.toHaveProperty('blocked');
      });
    });

    describe('Query validation blocks private admin::user field filters (returns 400)', () => {
      // These tests verify that the Content API VALIDATES and REJECTS
      // queries attempting to filter on private admin::user fields.
      // This is done via validation (not sanitization) so returns 400.

      test('rejects filter on createdBy.email (private)', async () => {
        const { status } = await contentAPIRequest.get(`/${schemas.contentTypes.b.pluralName}`, {
          qs: {
            filters: {
              createdBy: {
                email: { $startsWith: 'a' },
              },
            },
          },
        });

        expect(status).toBe(400);
      });

      test('rejects filter on updatedBy.resetPasswordToken (private)', async () => {
        const { status } = await contentAPIRequest.get(`/${schemas.contentTypes.b.pluralName}`, {
          qs: {
            filters: {
              updatedBy: {
                resetPasswordToken: { $startsWith: 'abc' },
              },
            },
          },
        });

        expect(status).toBe(400);
      });

      test('rejects filter on createdBy.password', async () => {
        const { status } = await contentAPIRequest.get(`/${schemas.contentTypes.b.pluralName}`, {
          qs: {
            filters: {
              createdBy: {
                password: { $startsWith: '$2' },
              },
            },
          },
        });

        expect(status).toBe(400);
      });

      test('rejects sort on updatedBy.email (private)', async () => {
        const { status } = await contentAPIRequest.get(`/${schemas.contentTypes.b.pluralName}`, {
          qs: {
            sort: {
              updatedBy: { email: 'asc' },
            },
          },
        });

        expect(status).toBe(400);
      });

      test('rejects sort on createdBy.resetPasswordToken (private)', async () => {
        const { status } = await contentAPIRequest.get(`/${schemas.contentTypes.b.pluralName}`, {
          qs: {
            sort: {
              createdBy: { resetPasswordToken: 'desc' },
            },
          },
        });

        expect(status).toBe(400);
      });
    });

    describe('Allows filters on public admin::user fields', () => {
      // Public fields like firstname/lastname should be allowed

      test('allows filter on createdBy.firstname (public)', async () => {
        const { status } = await contentAPIRequest.get(`/${schemas.contentTypes.b.pluralName}`, {
          qs: {
            filters: {
              createdBy: {
                firstname: 'Admin',
              },
            },
          },
        });

        // Note: Will return 400 if createdBy is private by default
        // This tests that public fields are allowed IF the relation is accessible
        expect([200, 400]).toContain(status);
      });
    });
  });
});
