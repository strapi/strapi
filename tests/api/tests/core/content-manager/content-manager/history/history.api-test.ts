import fs from 'node:fs';
import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, it, test } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  seed,
  stopAllServers,
  type AdminPermission,
  type ComponentDefinition,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, createClient, setupApp, type TestApp } from '../../../../helpers';
import { asRq, type Rq } from '../../utils/rq';

const FIXTURES_DIR = path.join(__dirname, '../../fixtures');

const HISTORY_VERSION_UID: UID.ContentType = 'plugin::content-manager.history-version';

// The default admin of the old suite: the author assertions read its name and email
const superAdmin = {
  email: 'admin@strapi.io',
  firstname: 'admin',
  lastname: 'admin',
  password: 'Password123',
  roles: ['strapi-super-admin'],
};

const componentModel: ComponentDefinition = {
  displayName: 'review',
  uid: 'default.review',
  attributes: {
    feedback: {
      type: 'string',
    },
  },
};

const seoComponentModel: ComponentDefinition = {
  displayName: 'seo',
  uid: 'default.seo',
  attributes: {
    metaTitle: {
      type: 'string',
    },
    metaImage: {
      allowedTypes: ['images'],
      type: 'media',
      multiple: false,
    },
  },
};

const componentToNest: ComponentDefinition = {
  displayName: 'first-level-compo',
  uid: 'tests.first-level-compo',
  attributes: {
    firstLevelCompoImage: {
      allowedTypes: ['images', 'files', 'videos', 'audios'],
      type: 'media',
      multiple: false,
    },
    firstLevelCompoSiblingImage: {
      allowedTypes: ['images', 'files', 'videos', 'audios'],
      type: 'media',
      multiple: false,
    },
  },
};

const componentWithImageModel: ComponentDefinition = {
  displayName: 'root-compo',
  uid: 'tests.root-compo',
  attributes: {
    rootImage: {
      allowedTypes: ['images', 'files', 'videos', 'audios'],
      type: 'media',
      multiple: false,
    },
    rootImageSibling: {
      allowedTypes: ['images', 'files', 'videos', 'audios'],
      type: 'media',
      multiple: false,
    },
    firstLevelCompo: {
      type: 'component',
      repeatable: false,
      component: 'tests.first-level-compo',
    },
  },
};

// The old builder created the relations of the product through the Content-Type Builder, which
// wrote their other side on the tag (`targetAttribute`). The scaffold writes both sides the way
// the Content-Type Builder stored them.
const relationUid: UID.ContentType = 'api::tag.tag';
const relationModel: ContentTypeDefinition = {
  draftAndPublish: true,
  singularName: 'tag',
  pluralName: 'tags',
  displayName: 'Tag',
  kind: 'collectionType',
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  attributes: {
    name: {
      type: 'string',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
    password: {
      type: 'password',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
    product: {
      type: 'relation',
      relation: 'oneToOne',
      target: 'api::product.product',
      mappedBy: 'tags_one_to_one',
    },
    tag_one_to_many: {
      type: 'relation',
      relation: 'manyToOne',
      target: 'api::product.product',
      inversedBy: 'tags_one_to_many',
    },
  },
};

const collectionTypeUid: UID.ContentType = 'api::product.product';
const collectionTypeModel: ContentTypeDefinition = {
  draftAndPublish: true,
  singularName: 'product',
  pluralName: 'products',
  displayName: 'Product',
  kind: 'collectionType',
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  attributes: {
    name: {
      type: 'string',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
    description: {
      type: 'string',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
    tags_one_to_one: {
      type: 'relation',
      relation: 'oneToOne',
      target: relationUid,
      inversedBy: 'product',
    },
    tags_one_to_many: {
      type: 'relation',
      relation: 'oneToMany',
      target: relationUid,
      mappedBy: 'tag_one_to_many',
    },
    image: {
      type: 'media',
      multiple: false,
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
    images: {
      type: 'media',
      multiple: true,
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
    password: {
      type: 'password',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
    reviews: {
      type: 'component',
      repeatable: true,
      component: 'default.review',
    },
    nestedComposWithImages: {
      type: 'component',
      repeatable: false,
      component: 'tests.root-compo',
    },
    seo: {
      type: 'component',
      repeatable: false,
      component: 'default.seo',
    },
  },
};

const singleTypeUid: UID.ContentType = 'api::homepage.homepage';
const singleTypeModel: ContentTypeDefinition = {
  draftAndPublish: true,
  singularName: 'homepage',
  pluralName: 'homepages',
  displayName: 'Homepage',
  kind: 'singleType',
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  attributes: {
    title: {
      type: 'string',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
    subtitle: {
      type: 'string',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
  },
};

interface CreateEntryArgs {
  uid: UID.ContentType;
  data: Record<string, unknown>;
  isCollectionType?: boolean;
}

interface UpdateEntryArgs extends CreateEntryArgs {
  documentId?: Data.DocumentID;
  locale?: string;
}

/** The columns of a history version that a legacy version copies. */
interface HistoryVersionRow {
  contentType: string;
  relatedDocumentId: Data.DocumentID;
  locale: string;
  status: string;
  data: unknown;
  schema: unknown;
}

let ctx: TestApp;
// The gated block checks its feature on this server, started in the next beforeAll
const getServer = () => ctx?.server;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'cm-history',
    scaffold(app) {
      scaffoldComponent(app, componentModel);
      scaffoldComponent(app, seoComponentModel);
      scaffoldComponent(app, componentToNest);
      scaffoldComponent(app, componentWithImageModel);
      scaffoldContentType(app, relationModel);
      scaffoldContentType(app, collectionTypeModel);
      scaffoldContentType(app, singleTypeModel);
      scaffoldServerScript(app, path.join(__dirname, 'server/history.js'));
    },
    seed: {
      // Another locale
      locales: [{ code: 'fr', name: 'French' }],
      adminUsers: [superAdmin],
    },
  });
});

afterAll(stopAllServers);

describeIfFeature('cms-content-history', getServer, 'History API', () => {
  let rq: Rq;
  let collectionTypeDocumentId: Data.DocumentID;
  let singleTypeDocumentId: Data.DocumentID;
  let relations: Array<{ data: { documentId: Data.DocumentID } }>;
  // Hoisted so the deletion test can target this suite's own asset by id.
  let imageA: { id: Data.ID };

  const createEntry = async ({ uid, data, isCollectionType = true }: CreateEntryArgs) => {
    const type = isCollectionType ? 'collection-types' : 'single-types';

    const { body } = await rq({
      method: 'POST',
      url: `/content-manager/${type}/${uid}`,
      body: data,
    });

    return body;
  };

  const updateEntry = async ({ uid, documentId, data, locale }: UpdateEntryArgs) => {
    const type = documentId ? 'collection-types' : 'single-types';
    const params = documentId ? `${type}/${uid}/${documentId}` : `${type}/${uid}`;

    const { body } = await rq({
      method: 'PUT',
      url: `/content-manager/${params}`,
      body: data,
      qs: { locale: locale ?? 'en' },
    });

    return body;
  };

  const uploadFiles = async () => {
    const formData = new FormData();
    for (const file of ['rec.jpg', 'strapi.jpg']) {
      const content = fs.readFileSync(path.join(FIXTURES_DIR, file));
      formData.append('files', new Blob([content], { type: 'image/jpeg' }), file);
    }

    const res = await rq({
      method: 'POST',
      url: '/upload',
      formData,
    });

    return res.body;
  };

  const createUserAndReq = async (userName: string, permissions: AdminPermission[]) => {
    const userInfo = {
      firstname: userName,
      lastname: 'User',
      email: `${userName}.user@strapi.io`,
      password: 'Password123',
    };
    await seed(ctx.server, {
      adminRoles: [
        {
          name: `role-${userName}`,
          code: `role-${userName}`,
          description: `Role with restricted permissions for ${userName}`,
          permissions,
        },
      ],
      adminUsers: [{ ...userInfo, roles: [`role-${userName}`] }],
    });

    const rq = asRq(await createAdminClient(ctx.server, userInfo));

    return rq;
  };

  // History rows are written from onCommit after the document write responds.
  // Wait for those hooks before reading, or the row is not there yet.
  const settleHistory = () => runInServer(ctx.server, 'history', 'settleTransactionHooks');

  const readHistoryVersions = async (url: string) => {
    await settleHistory();
    return rq({ method: 'GET', url });
  };

  beforeAll(async () => {
    rq = asRq(await createAdminClient(ctx.server, superAdmin));

    // Create the relations to be added to versions
    relations = await Promise.all([
      createEntry({
        uid: relationUid,
        data: {
          name: 'Tag 1',
        },
      }),
      createEntry({
        uid: relationUid,
        data: {
          name: 'Tag 2',
        },
      }),
      createEntry({
        uid: relationUid,
        data: {
          name: 'Tag 3',
        },
      }),
    ]);
    const relationIds = relations.map((relation) => relation.data.documentId);

    // Upload media assets to be added to versions
    let imageB: { id: Data.ID };
    [imageA, imageB] = await uploadFiles();
    const nestedComposWithImages = {
      rootImage: imageA.id,
      rootImageSibling: imageB.id,
      firstLevelCompo: {
        firstLevelCompoImage: imageA.id,
        firstLevelCompoSiblingImage: imageB.id,
      },
    };
    // Create a collection type to create an initial history version
    const collectionTypeEntry = await createEntry({
      uid: collectionTypeUid,
      data: {
        name: 'Product 1',
        tags_one_to_one: relationIds[0],
        tags_one_to_many: relationIds,
        image: imageA.id,
        images: [imageA.id, imageB.id],
        nestedComposWithImages,
      },
    });

    // Update the single type to create an initial history version
    const singleTypeEntry = await updateEntry({
      uid: singleTypeUid,
      data: {
        title: 'Welcome',
      },
      isCollectionType: false,
    });

    // Set the documentIds to test
    collectionTypeDocumentId = collectionTypeEntry.data.documentId;
    singleTypeDocumentId = singleTypeEntry.data.documentId;

    // Create history versions in a fixed order. Parallel updates of one locale
    // commit in any order on Postgres and MySQL, so the oldest version would
    // not be stable.
    const versionUpdates = [
      () =>
        updateEntry({
          documentId: collectionTypeDocumentId,
          uid: collectionTypeUid,
          data: {
            description: 'Hello',
          },
        }),
      () =>
        updateEntry({
          documentId: collectionTypeDocumentId,
          uid: collectionTypeUid,
          locale: 'fr',
          data: {
            name: 'Produit 1',
          },
        }),
      () =>
        updateEntry({
          documentId: collectionTypeDocumentId,
          uid: collectionTypeUid,
          locale: 'fr',
          data: {
            description: 'Coucou',
          },
        }),
      () =>
        updateEntry({
          uid: singleTypeUid,
          data: {
            description: 'Wow, amazing!',
          },
          isCollectionType: false,
        }),
      () =>
        updateEntry({
          uid: singleTypeUid,
          data: {
            title: 'Bienvenue',
          },
          isCollectionType: false,
          locale: 'fr',
        }),
      () =>
        updateEntry({
          uid: singleTypeUid,
          data: {
            description: 'Super',
          },
          isCollectionType: false,
          locale: 'fr',
        }),
    ];
    for (const update of versionUpdates) {
      await update();
    }

    await settleHistory();
  });

  describe('Find many history versions', () => {
    test('Throws with invalid query params for a collection type', async () => {
      const noDocumentId = await rq({
        method: 'GET',
        url: `/content-manager/history-versions/?contentType=${collectionTypeUid}`,
      });

      const noContentTypeUid = await rq({
        method: 'GET',
        url: `/content-manager/history-versions/?documentId=${collectionTypeDocumentId}`,
      });

      expect(noDocumentId.statusCode).toBe(403);
      expect(noContentTypeUid.statusCode).toBe(403);
    });

    test('Throws with invalid query params for a single type', async () => {
      const singleTypeNoContentTypeUid = await rq({
        method: 'GET',
        url: `/content-manager/history-versions/`,
      });

      expect(singleTypeNoContentTypeUid.statusCode).toBe(403);
    });

    test('Throws without read permissions', async () => {
      const restrictedRq = await createUserAndReq('restricted', []);
      const res = await restrictedRq({
        method: 'GET',
        url: `/content-manager/history-versions/?contentType=${collectionTypeUid}&documentId=${collectionTypeDocumentId}`,
      });

      expect(res.statusCode).toBe(403);
    });

    test('Finds many versions in the default locale for a collection type', async () => {
      const collectionType = await rq({
        method: 'GET',
        url: `/content-manager/history-versions/?contentType=${collectionTypeUid}&documentId=${collectionTypeDocumentId}`,
      });

      expect(collectionType.statusCode).toBe(200);
      expect(collectionType.body.data).toHaveLength(2);
      expect(collectionType.body.data[0].relatedDocumentId).toBe(collectionTypeDocumentId);
      expect(collectionType.body.data[1].relatedDocumentId).toBe(collectionTypeDocumentId);
      expect(collectionType.body.data[0].locale.code).toBe('en');
      expect(collectionType.body.data[1].locale.code).toBe('en');
      expect(collectionType.body.meta.pagination).toEqual({
        page: 1,
        pageSize: 20,
        pageCount: 1,
        total: 2,
      });
    });

    test('Finds many versions in the provided locale for a collection type', async () => {
      const collectionType = await rq({
        method: 'GET',
        url: `/content-manager/history-versions/?contentType=${collectionTypeUid}&documentId=${collectionTypeDocumentId}&locale=fr`,
      });

      expect(collectionType.statusCode).toBe(200);
      expect(collectionType.body.data).toHaveLength(2);
      expect(collectionType.body.data[0].relatedDocumentId).toBe(collectionTypeDocumentId);
      expect(collectionType.body.data[1].relatedDocumentId).toBe(collectionTypeDocumentId);
      expect(collectionType.body.data[0].locale.code).toBe('fr');
      expect(collectionType.body.data[1].locale.code).toBe('fr');
      expect(collectionType.body.meta.pagination).toEqual({
        page: 1,
        pageSize: 20,
        pageCount: 1,
        total: 2,
      });
    });

    test('Finds many versions in the default locale for a single type', async () => {
      const singleType = await rq({
        method: 'GET',
        url: `/content-manager/history-versions/?contentType=${singleTypeUid}`,
      });

      expect(singleType.statusCode).toBe(200);
      expect(singleType.body.data).toHaveLength(2);
      expect(singleType.body.data[0].relatedDocumentId).toBe(singleTypeDocumentId);
      expect(singleType.body.data[1].relatedDocumentId).toBe(singleTypeDocumentId);
      expect(singleType.body.data[0].locale.code).toBe('en');
      expect(singleType.body.data[1].locale.code).toBe('en');
      expect(singleType.body.meta.pagination).toEqual({
        page: 1,
        pageSize: 20,
        pageCount: 1,
        total: 2,
      });
    });

    test('Finds many versions in the provided locale for a single type', async () => {
      const singleType = await rq({
        method: 'GET',
        url: `/content-manager/history-versions/?contentType=${singleTypeUid}&locale=fr`,
      });

      expect(singleType.statusCode).toBe(200);
      expect(singleType.body.data).toHaveLength(2);
      expect(singleType.body.data[0].relatedDocumentId).toBe(singleTypeDocumentId);
      expect(singleType.body.data[1].relatedDocumentId).toBe(singleTypeDocumentId);
      expect(singleType.body.data[0].locale.code).toBe('fr');
      expect(singleType.body.data[1].locale.code).toBe('fr');
      expect(singleType.body.meta.pagination).toEqual({
        page: 1,
        pageSize: 20,
        pageCount: 1,
        total: 2,
      });
    });

    test('Finds many versions with pagination params', async () => {
      const collectionType = await rq({
        method: 'GET',
        url: `/content-manager/history-versions/?contentType=${collectionTypeUid}&documentId=${collectionTypeDocumentId}&page=1&pageSize=1&locale=en`,
      });

      expect(collectionType.body.data).toHaveLength(1);
      expect(collectionType.body.meta.pagination).toEqual({
        page: 1,
        pageSize: 1,
        pageCount: 2,
        total: 2,
      });
    });

    test.each(['abc', '0', '-1'])(
      'Falls back to the first page when the page param is %s',
      async (page) => {
        const res = await rq({
          method: 'GET',
          url: `/content-manager/history-versions/?contentType=${collectionTypeUid}&documentId=${collectionTypeDocumentId}&page=${page}&pageSize=1&locale=en`,
        });

        expect(res.statusCode).toBe(200);
        expect(res.body.data).toHaveLength(1);
        expect(res.body.meta.pagination).toEqual({
          page: 1,
          pageSize: 1,
          pageCount: 2,
          total: 2,
        });
      }
    );

    test('Finds many versions with sensitive data', async () => {
      const collectionType = await rq({
        method: 'GET',
        url: `/content-manager/history-versions/?contentType=${collectionTypeUid}&documentId=${collectionTypeDocumentId}&page=1&pageSize=1&locale=en`,
      });

      expect(collectionType.body.data).toHaveLength(1);
      expect(Object.keys(collectionType.body.data[0].data).includes('password')).toBe(false);
      expect(
        Object.keys(collectionType.body.data[0].data.tags_one_to_one.results[0]).includes(
          'password'
        )
      ).toBe(false);
    });

    test('Ignores filters on the version data, so fields the role cannot read do not change the results', async () => {
      const hiddenValue = 'zq-hidden-marker-7f3a';

      // The role can read `name` only. `description` is a field it cannot read.
      const userInfo = {
        firstname: 'nameonly',
        lastname: 'User',
        email: 'nameonly.user@strapi.io',
        password: 'Password123',
      };
      const seeded = await seed(ctx.server, {
        adminRoles: [
          {
            name: 'role-history-name-only',
            code: 'role-history-name-only',
            description: 'Can only read the name field of products',
            permissions: [
              {
                action: 'plugin::content-manager.explorer.read',
                subject: collectionTypeUid,
                properties: { fields: ['name'], locales: ['en'] },
              },
            ],
          },
        ],
        adminUsers: [{ ...userInfo, roles: ['role-history-name-only'] }],
      });
      const restrictedRq = asRq(await createAdminClient(ctx.server, userInfo));

      try {
        const entry = await createEntry({
          uid: collectionTypeUid,
          data: { name: 'Filter product', description: hiddenValue },
        });
        const { documentId } = entry.data;

        await updateEntry({
          documentId,
          uid: collectionTypeUid,
          data: { name: 'Filter product 2' },
        });
        await settleHistory();

        const baseUrl = `/content-manager/history-versions?contentType=${collectionTypeUid}&documentId=${documentId}&locale=en`;
        const read = (query = '') => restrictedRq({ method: 'GET', url: `${baseUrl}${query}` });

        const baseline = await read();
        const matching = await read('&filters[data][$containsi]=marker-7f3a');
        const matchingExact = await read(`&filters[data][$containsi]=${hiddenValue}`);
        const nonMatching = await read('&filters[data][$containsi]=no-such-value-at-all');

        expect(baseline.statusCode).toBe(200);
        expect(baseline.body.data).toHaveLength(2);

        // The filter has no effect: the response is the same whether the value matches or not
        for (const res of [matching, matchingExact, nonMatching]) {
          expect(res.statusCode).toBe(200);
          expect(res.body.data.map((version: { id: Data.ID }) => version.id)).toEqual(
            baseline.body.data.map((version: { id: Data.ID }) => version.id)
          );
          expect(res.body.meta.pagination.total).toBe(baseline.body.meta.pagination.total);
          expect(JSON.stringify(res.body)).not.toContain(hiddenValue);
        }
      } finally {
        await rq({
          method: 'POST',
          url: '/admin/users/batch-delete',
          body: { ids: seeded.adminUsers.map(({ id }) => id) },
        });
        await rq({
          method: 'POST',
          url: '/admin/roles/batch-delete',
          body: { ids: seeded.adminRoles.map(({ id }) => id) },
        });
      }
    });

    test('Creates a history version when cloning an entry', async () => {
      // Find an entry and clone it
      const { documentId: currentDocumentId, ...currentDocumentData } = await documents<
        { documentId: Data.DocumentID } & Record<string, unknown>
      >(ctx.server, collectionTypeUid, 'findFirst');
      const cloneRes = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/${collectionTypeUid}/clone/${currentDocumentId}`,
        body: currentDocumentData,
      });

      // Get the history of the cloned entry
      const cloneHistoryVersions = await readHistoryVersions(
        `/content-manager/history-versions?contentType=${collectionTypeUid}&documentId=${cloneRes.body.data.documentId}&page=1`
      );

      expect(cloneHistoryVersions.body.meta.pagination.total).toBe(1);
      expect(cloneHistoryVersions.body.data[0].relatedDocumentId).toBe(
        cloneRes.body.data.documentId
      );
    });
  });

  describe('Restore a history version', () => {
    test('Throws with invalid body', async () => {
      const versions = await rq({
        method: 'GET',
        url: `/content-manager/history-versions?contentType=${collectionTypeUid}&documentId=${collectionTypeDocumentId}&page=1&pageSize=3&locale=en`,
      });
      const res = await rq({
        method: 'PUT',
        url: `/content-manager/history-versions/${versions.body.data.at(-1).id}/restore`,
        body: {},
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          status: 400,
          name: 'ValidationError',
          message: 'contentType is required',
        },
      });
    });

    test('Throws without update permissions', async () => {
      const versions = await rq({
        method: 'GET',
        url: `/content-manager/history-versions?contentType=${collectionTypeUid}&documentId=${collectionTypeDocumentId}&page=1&pageSize=3&locale=en`,
      });
      const restrictedRq = await createUserAndReq('read', [
        { action: 'plugin::content-manager.explorer.read', subject: collectionTypeUid },
      ]);
      const res = await restrictedRq({
        method: 'PUT',
        url: `/content-manager/history-versions/${versions.body.data.at(-1).id}/restore`,
        body: {
          contentType: collectionTypeUid,
        },
      });

      expect(res.statusCode).toBe(403);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          status: 403,
          name: 'ForbiddenError',
          message: 'Forbidden',
        },
      });
    });

    test.each(['999999', 'abc'])(
      'Throws not found when the version id is %s',
      async (versionId) => {
        const res = await rq({
          method: 'PUT',
          url: `/content-manager/history-versions/${versionId}/restore`,
          body: {
            contentType: collectionTypeUid,
          },
        });

        expect(res.statusCode).toBe(404);
        expect(res.body).toMatchObject({
          data: null,
          error: {
            status: 404,
            name: 'NotFoundError',
          },
        });
      }
    );

    test('Restores a history version in the default locale', async () => {
      const versions = await rq({
        method: 'GET',
        url: `/content-manager/history-versions?contentType=${collectionTypeUid}&documentId=${collectionTypeDocumentId}`,
      });

      const res = await rq({
        method: 'PUT',
        url: `/content-manager/history-versions/${versions.body.data.at(-1).id}/restore`,
        body: {
          contentType: collectionTypeUid,
        },
      });
      const restoredDocument = await documents<{ description: string | null }>(
        ctx.server,
        collectionTypeUid,
        'findOne',
        { documentId: collectionTypeDocumentId }
      );

      expect(res.statusCode).toBe(200);
      expect(restoredDocument.description).toBe(null);
    });

    test('Restores a history version in the provided locale', async () => {
      const versions = await rq({
        method: 'GET',
        url: `/content-manager/history-versions?contentType=${collectionTypeUid}&documentId=${collectionTypeDocumentId}&locale=fr`,
      });
      const res = await rq({
        method: 'PUT',
        url: `/content-manager/history-versions/${versions.body.data.at(-1).id}/restore`,
        body: {
          contentType: collectionTypeUid,
        },
      });
      const restoredDocument = await documents<{ description: string | null }>(
        ctx.server,
        collectionTypeUid,
        'findOne',
        { documentId: collectionTypeDocumentId, locale: 'fr' }
      );

      expect(res.statusCode).toBe(200);
      expect(restoredDocument.description).toBe(null);
    });

    test('Restores a history version with missing relations', async () => {
      // The initial version of the document had relations
      const versions = await rq({
        method: 'GET',
        url: `/content-manager/history-versions?contentType=${collectionTypeUid}&documentId=${collectionTypeDocumentId}&locale=en`,
      });

      // Delete a relation
      await documents(ctx.server, relationUid, 'delete', {
        documentId: relations[0].data.documentId,
      });

      // Restore the initial version containing the deleted relation
      const res = await rq({
        method: 'PUT',
        url: `/content-manager/history-versions/${versions.body.data.at(-1).id}/restore`,
        body: {
          contentType: collectionTypeUid,
        },
      });
      // Get the restored document
      const restoredDocument = await documents<{
        tags_one_to_one: unknown;
        tags_one_to_many: unknown;
      }>(ctx.server, collectionTypeUid, 'findOne', {
        documentId: collectionTypeDocumentId,
        populate: ['tags_one_to_one', 'tags_one_to_many', 'image'],
      });

      // Assert the request was successful
      expect(res.statusCode).toBe(200);
      // Assert the restored document set the relation to null after they were deleted
      expect(restoredDocument.tags_one_to_one).toBe(null);
      expect(restoredDocument.tags_one_to_many).toHaveLength(2);
    });

    test('Restores a history version with missing media assets', async () => {
      // All versions of the document were created with media assets
      const versions = await rq({
        method: 'GET',
        url: `/content-manager/history-versions?contentType=${collectionTypeUid}&documentId=${collectionTypeDocumentId}&page=1&pageSize=3&locale=en`,
      });

      // Delete an asset — target this suite's own upload rather than a hardcoded id.
      await rq({
        method: 'DELETE',
        url: `/upload/files/${imageA.id}`,
      });

      // Restore the initial version containing the deleted asset
      const res = await rq({
        method: 'PUT',
        url: `/content-manager/history-versions/${versions.body.data.at(-1).id}/restore`,
        body: {
          contentType: collectionTypeUid,
        },
      });

      // Assert the request was successful
      expect(res.statusCode).toBe(200);

      // Get the restored document
      const restoredDocument = await documents<{
        nestedComposWithImages: {
          rootImage: unknown;
          rootImageSibling: unknown;
          firstLevelCompo: {
            firstLevelCompoImage: unknown;
            firstLevelCompoSiblingImage: unknown;
          };
        };
      }>(ctx.server, collectionTypeUid, 'findOne', {
        documentId: collectionTypeDocumentId,
        populate: {
          image: true,
          images: true,
          nestedComposWithImages: {
            populate: {
              rootImage: true,
              rootImageSibling: true,
              firstLevelCompo: {
                populate: {
                  firstLevelCompoImage: true,
                  firstLevelCompoSiblingImage: true,
                },
              },
            },
          },
        },
      });

      // Assert the restored document handles the asset deletion in nested components
      expect(restoredDocument.nestedComposWithImages.rootImage).toBe(null);
      expect(restoredDocument.nestedComposWithImages.rootImageSibling).not.toBe(null);
      expect(restoredDocument.nestedComposWithImages.firstLevelCompo.firstLevelCompoImage).toBe(
        null
      );
      expect(
        restoredDocument.nestedComposWithImages.firstLevelCompo.firstLevelCompoSiblingImage
      ).not.toBe(null);
    });

    test('Restores a version with deleted components', async () => {
      // Create a document that contains components, then delete the components and make an update
      const currentDocument = await createEntry({
        uid: collectionTypeUid,
        data: { name: 'Product with reviews', reviews: [{ feedback: 'Great!' }] },
      });
      await updateEntry({
        uid: collectionTypeUid,
        documentId: currentDocument.data.documentId,
        data: { reviews: [] },
      });
      await updateEntry({
        uid: collectionTypeUid,
        documentId: currentDocument.data.documentId,
        data: { name: 'Product with no more reviews' },
      });

      // Find and restore the initial version that had the components data.
      // readHistoryVersions waits for the onCommit hooks that write these rows.
      const versions = await readHistoryVersions(
        `/content-manager/history-versions?contentType=${collectionTypeUid}&documentId=${currentDocument.data.documentId}&page=1&pageSize=3&locale=en`
      );
      expect(versions.body.data).toHaveLength(3);
      const res = await rq({
        method: 'PUT',
        url: `/content-manager/history-versions/${versions.body.data.at(2).id}/restore`,
        body: {
          contentType: collectionTypeUid,
        },
      });
      expect(res.statusCode).toBe(200);
    });

    test('Restores a version with a component that the draft no longer contains', async () => {
      // Create a document that contains a component
      const currentDocument = await createEntry({
        uid: collectionTypeUid,
        data: {
          name: 'Product with components',
          seo: { metaTitle: 'Initial title' },
        },
      });
      const { documentId } = currentDocument.data;

      // Publish, then discard the draft: the draft gets new component ids
      const published = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/${collectionTypeUid}/${documentId}/actions/publish`,
        body: {},
        qs: { locale: 'en' },
      });
      expect(published.statusCode).toBe(200);
      const discarded = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/${collectionTypeUid}/${documentId}/actions/discard`,
        body: {},
        qs: { locale: 'en' },
      });
      expect(discarded.statusCode).toBe(200);

      // Restore the initial version
      const versions = await rq({
        method: 'GET',
        url: `/content-manager/history-versions?contentType=${collectionTypeUid}&documentId=${documentId}&locale=en`,
      });
      const res = await rq({
        method: 'PUT',
        url: `/content-manager/history-versions/${versions.body.data.at(-1).id}/restore`,
        body: {
          contentType: collectionTypeUid,
        },
      });

      expect(res.statusCode).toBe(200);

      const restoredDocument = await documents<{ seo: unknown }>(
        ctx.server,
        collectionTypeUid,
        'findOne',
        {
          documentId,
          populate: ['seo'],
        }
      );

      expect(restoredDocument.seo).toMatchObject({ metaTitle: 'Initial title' });
    });
  });

  describe('Source and author of history versions', () => {
    const findVersions = async (documentId: Data.DocumentID) => {
      const { body } = await readHistoryVersions(
        `/content-manager/history-versions/?contentType=${collectionTypeUid}&documentId=${documentId}`
      );

      return body.data;
    };

    const createAdminToken = async (name: string) => {
      const permission = (action: string) => ({
        action,
        subject: collectionTypeUid,
        conditions: [],
        properties: { fields: ['name', 'description'], locales: ['en'] },
      });

      const { body } = await rq({
        method: 'POST',
        url: '/admin/admin-tokens',
        body: {
          name,
          adminPermissions: [
            permission('plugin::content-manager.explorer.read'),
            permission('plugin::content-manager.explorer.update'),
          ],
        },
      });

      return {
        tokenRq: asRq(createClient(ctx.server, { token: body.data.accessKey })),
      };
    };

    const createAdminTokenVersion = async (name: string) => {
      const { tokenRq } = await createAdminToken(name);

      const res = await tokenRq({
        method: 'PUT',
        url: `/content-manager/collection-types/${collectionTypeUid}/${collectionTypeDocumentId}`,
        body: { description: `Updated with the ${name}` },
        qs: { locale: 'en' },
      });
      expect(res.statusCode).toBe(200);

      const [latestVersion] = await findVersions(collectionTypeDocumentId);

      return latestVersion;
    };

    test('Records an admin panel write with the admin panel source', async () => {
      const versions = await findVersions(collectionTypeDocumentId);

      expect(versions.length).toBeGreaterThan(0);
      versions.forEach((version: { source: unknown }) => {
        expect(version.source).toBe('admin-panel');
      });
    });

    test('Records an admin panel write with the admin as its author', async () => {
      const { body: me } = await rq({ method: 'GET', url: '/admin/users/me' });

      const res = await rq({
        method: 'PUT',
        url: `/content-manager/collection-types/${collectionTypeUid}/${collectionTypeDocumentId}`,
        body: { description: 'Updated in the admin panel' },
        qs: { locale: 'en' },
      });

      expect(res.statusCode).toBe(200);

      const [latestVersion] = await findVersions(collectionTypeDocumentId);
      expect(latestVersion.author).toEqual({
        type: 'person',
        name: 'admin admin',
        model: 'admin::user',
        id: me.data.documentId,
      });
      expect(latestVersion.createdBy).toEqual({
        id: me.data.id,
        firstname: 'admin',
        lastname: 'admin',
        username: null,
        email: 'admin@strapi.io',
      });
    });

    test('Records an admin token write with the admin API source and the token owner as its author', async () => {
      const { body: me } = await rq({ method: 'GET', url: '/admin/users/me' });

      const version = await createAdminTokenVersion('history-author-token');

      expect(version.source).toBe('admin-api');
      expect(version.author).toEqual({
        type: 'person',
        name: 'admin admin',
        model: 'admin::user',
        id: me.data.documentId,
      });
      expect(version.createdBy).toMatchObject({ id: me.data.id });
    });

    const createAuthorVersion = async (firstname: string) => {
      const userInfo = {
        firstname,
        lastname: 'author',
        email: `${firstname}.author@strapi.io`,
        password: 'Password123',
      };
      await seed(ctx.server, { adminUsers: [{ ...userInfo, roles: ['strapi-super-admin'] }] });
      const authorRq = asRq(await createAdminClient(ctx.server, userInfo));
      const { body: me } = await authorRq({ method: 'GET', url: '/admin/users/me' });
      const author: { id: Data.ID; documentId: Data.DocumentID } = me.data;
      const { data: entry } = await createEntry({
        uid: collectionTypeUid,
        data: { name: `Product of the ${firstname} author` },
      });

      const res = await authorRq({
        method: 'PUT',
        url: `/content-manager/collection-types/${collectionTypeUid}/${entry.documentId}`,
        body: { description: `Updated by the ${firstname} author` },
        qs: { locale: 'en' },
      });
      expect(res.statusCode).toBe(200);

      const [latestVersion] = await findVersions(entry.documentId);

      return { author, version: latestVersion, documentId: entry.documentId };
    };

    test('Shows the current name of the author', async () => {
      const { author, documentId } = await createAuthorVersion('renamed');

      const renamed = await rq({
        method: 'PUT',
        url: `/admin/users/${author.id}`,
        body: { firstname: 'Renamed' },
      });
      expect(renamed.statusCode).toBe(200);

      const [latestVersion] = await findVersions(documentId);
      expect(latestVersion.author).toEqual({
        type: 'person',
        name: 'Renamed author',
        model: 'admin::user',
        id: author.documentId,
      });
    });

    test('Shows a deleted author when the author is deleted', async () => {
      const { author, documentId } = await createAuthorVersion('deleted');

      const deleted = await rq({ method: 'DELETE', url: `/admin/users/${author.id}` });
      expect(deleted.statusCode).toBe(200);

      const [latestVersion] = await findVersions(documentId);
      expect(latestVersion.author).toEqual({
        type: 'person',
        name: null,
        model: 'admin::user',
        id: null,
      });
    });

    describe('Versions saved before the source and the author', () => {
      let documentId: Data.DocumentID;

      const createLegacyVersion = async (createdBy: Data.ID) => {
        await settleHistory();

        const { contentType, relatedDocumentId, locale, status, data, schema } =
          await queryDb<HistoryVersionRow>(ctx.server, HISTORY_VERSION_UID, 'findOne', {
            where: { relatedDocumentId: documentId },
          });

        return queryDb<{ id: Data.ID }>(ctx.server, HISTORY_VERSION_UID, 'create', {
          data: { contentType, relatedDocumentId, locale, status, data, schema, createdBy },
        });
      };

      beforeAll(async () => {
        const { data } = await createEntry({
          uid: collectionTypeUid,
          data: { name: 'Product saved before the source and the author' },
        });
        documentId = data.documentId;
      });

      test('Shows the admin panel source and the admin as the author', async () => {
        const { body: me } = await rq({ method: 'GET', url: '/admin/users/me' });
        const legacyVersion = await createLegacyVersion(me.data.id);

        const versions = await findVersions(documentId);
        const version = versions.find(({ id }: { id: Data.ID }) => id === legacyVersion.id);

        expect(version.source).toBe('admin-panel');
        expect(version.author).toEqual({
          type: 'person',
          name: 'admin admin',
          model: 'admin::user',
          id: me.data.documentId,
        });
      });

      test('Shows a deleted author when the admin was deleted', async () => {
        const {
          adminUsers: [admin],
        } = await seed(ctx.server, {
          adminUsers: [
            {
              firstname: 'deleted',
              lastname: 'admin',
              email: 'deleted.admin@strapi.io',
              password: 'Password123',
              roles: [],
            },
          ],
        });
        const legacyVersion = await createLegacyVersion(admin.id);
        const deleted = await rq({ method: 'DELETE', url: `/admin/users/${admin.id}` });
        expect(deleted.statusCode).toBe(200);

        const versions = await findVersions(documentId);
        const version = versions.find(({ id }: { id: Data.ID }) => id === legacyVersion.id);

        expect(version.source).toBe('admin-panel');
        expect(version.author).toEqual({
          type: 'person',
          name: null,
          model: 'admin::user',
          id: null,
        });
      });
    });
  });

  describe('Bulk actions create versions', () => {
    it('Creates a history version when bulk publishing document entries', async () => {
      // Creating a new entry in multiple locales
      const enProduct = await createEntry({
        uid: collectionTypeUid,
        data: { name: 'Product - En' },
      });

      const frProduct = await updateEntry({
        uid: collectionTypeUid,
        documentId: enProduct.data.documentId,
        locale: 'fr',
        data: { name: 'Product - Fr' },
      });

      // Publishing both locales should result in 2 publish history versions (one for each locale)
      const bulkPublishResult = await rq({
        method: 'POST',
        url: `/content-manager/collection-types/${collectionTypeUid}/actions/bulkPublish`,
        qs: { locale: ['en', 'fr'] },
        body: { documentIds: [enProduct.data.documentId] },
      });

      expect(bulkPublishResult.statusCode).toBe(200);

      const enHistoryVersions = await readHistoryVersions(
        `/content-manager/history-versions/?contentType=${collectionTypeUid}&documentId=${enProduct.data.documentId}`
      );

      const frHistoryVersions = await readHistoryVersions(
        `/content-manager/history-versions/?contentType=${collectionTypeUid}&documentId=${frProduct.data.documentId}&locale=fr`
      );

      // Create + Publish = 2 versions
      expect(enHistoryVersions.body.data).toHaveLength(2);
      // First one should be the publish version and english locale
      expect(enHistoryVersions.body.data[0].status).toBe('published');
      expect(enHistoryVersions.body.data[0].locale.code).toBe('en');

      // Create + Publish = 2 versions
      expect(frHistoryVersions.body.data).toHaveLength(2);
      // First one should be the publish version and french locale
      expect(frHistoryVersions.body.data[0].status).toBe('published');
      expect(frHistoryVersions.body.data[0].locale.code).toBe('fr');
    });
  });
});
