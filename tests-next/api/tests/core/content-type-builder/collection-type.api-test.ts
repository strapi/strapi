/**
 * Integration test for the content-type-builder content types management apis
 */
import fs from 'node:fs';
import path from 'node:path';

import type { UID } from '@strapi/types';
import { strings } from '@strapi/utils';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { setupApp, type TestApp } from '../../helpers';
import type { Rq } from '../content-manager/utils/rq';
import { bootId, createAdminRq, ignoreSchemaFileChanges, waitForRestart } from './utils/restart';

let ctx: TestApp;
let rq: Rq;

const localTestData: { models: { dog: ContentTypeDefinition } } = {
  models: {
    dog: {
      singularName: 'dog',
      pluralName: 'dogs',
      collectionName: 'dogs-collection',
      displayName: 'Dog Display',
      kind: 'collectionType',
      attributes: {
        name: {
          type: 'string',
        },
      },
    },
  },
};

type NameField = 'singularName' | 'pluralName' | 'collectionName';

describe('Content Type Builder - Content types', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'ctb-collection-type',
      scaffold(app) {
        ignoreSchemaFileChanges(app);
        scaffoldContentType(app, localTestData.models.dog);
      },
    });
    rq = await createAdminRq(ctx.server);
  });

  afterAll(stopAllServers);

  describe('Collection Types', () => {
    const testCollectionTypeUID: UID.ContentType = 'api::test-collection-type.test-collection-type';
    const ctWithDpUID: UID.ContentType = 'api::ct-with-dp.ct-with-dp';

    test('Successful creation of a collection type', async () => {
      const previousBootId = await bootId(ctx.server);

      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/content-types',
        body: {
          contentType: {
            displayName: 'Test Collection Type',
            singularName: 'test-collection-type',
            pluralName: 'test-collection-types',
            draftAndPublish: true,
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
            },
          },
        },
      });

      expect(res.statusCode).toBe(201);
      expect(res.body).toEqual({
        data: {
          uid: testCollectionTypeUID,
        },
      });

      rq = await waitForRestart(ctx.server, previousBootId);
    });

    test('Get collection type returns full schema and information', async () => {
      const res = await rq({
        method: 'GET',
        url: `/content-type-builder/content-types/${testCollectionTypeUID}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchSnapshot();
    });

    test('Successful creation of a collection type', async () => {
      const previousBootId = await bootId(ctx.server);

      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/content-types',
        body: {
          contentType: {
            displayName: 'CT with DP',
            singularName: 'ct-with-dp',
            pluralName: 'ct-with-dps',
            draftAndPublish: true,
            attributes: {
              title: {
                type: 'string',
              },
            },
          },
        },
      });

      expect(res.statusCode).toBe(201);
      expect(res.body).toEqual({
        data: {
          uid: ctWithDpUID,
        },
      });

      rq = await waitForRestart(ctx.server, previousBootId);
    });

    test('Get collection type returns full schema and informations', async () => {
      const res = await rq({
        method: 'GET',
        url: `/content-type-builder/content-types/${ctWithDpUID}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchSnapshot();
    });

    test.each<[NameField, NameField, string]>([
      ['singularName', 'singularName', 'dog'],
      ['singularName', 'pluralName', 'dogs'],
      ['pluralName', 'singularName', 'dog'],
      ['pluralName', 'pluralName', 'dogs'],
      ['pluralName', 'collectionName', 'dogs-collection'],
    ])(
      `Cannot use %j that exists as another type's %j`,
      async (sourceField, matchField, sourceValue) => {
        const body: { contentType: Record<string, unknown> } = {
          contentType: {
            displayName: 'Frogs Frogs Frogs',
            pluralName: 'safe-plural-name',
            singularName: 'safe-singular-name',
            collectionName: 'safe-collection-name',
            attributes: {
              name: {
                type: 'string',
              },
            },
          },
        };

        // set the conflicting name in the given field
        const conflictingName = localTestData.models.dog[matchField];
        body.contentType[sourceField] = conflictingName;

        const res = await rq({
          method: 'POST',
          url: '/content-type-builder/content-types',
          body,
        });

        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
          error: {
            details: {
              errors: [
                {
                  message: `contentType: name \`${conflictingName}\` is already being used by another content type.`,
                  name: 'ValidationError',
                  path: ['contentType', sourceField],
                  value: sourceValue,
                },
              ],
            },
            message: `contentType: name \`${conflictingName}\` is already being used by another content type.`,
            name: 'ValidationError',
          },
        });
      }
    );

    test.each(['strapi', '_strapi', '__strapi'])(
      'Cannot use %s prefix for content type name',
      async (prefix) => {
        const res = await rq({
          method: 'POST',
          url: '/content-type-builder/content-types',
          body: {
            contentType: {
              displayName: 'unique string',
              singularName: `${strings.toKebabCase(prefix)}-singular`,
              pluralName: `${strings.toKebabCase(prefix)}-plural`,
              attributes: {
                [prefix]: {
                  type: 'string',
                },
              },
            },
          },
        });

        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
          error: {
            details: {
              errors: [
                {
                  message:
                    'Attribute keys cannot be one of id, document_id, created_at, updated_at, published_at, created_by_id, updated_by_id, created_by, updated_by, entry_id, localizations, meta, locale, __component, __contentType, strapi*, _strapi*, __strapi*, status',
                  name: 'ValidationError',
                  path: ['contentType', 'attributes', prefix],
                  value: {
                    type: 'string',
                  },
                },
                {
                  message:
                    'Content Type name cannot be one of boolean, date, date_time, time, upload, document, then, strapi*, _strapi*, __strapi*',
                  name: 'ValidationError',
                  path: ['contentType', 'singularName'],
                  value: 'strapi-singular',
                },
                {
                  message:
                    'Content Type name cannot be one of boolean, date, date_time, time, upload, document, then, strapi*, _strapi*, __strapi*',
                  name: 'ValidationError',
                  path: ['contentType', 'pluralName'],
                  value: 'strapi-plural',
                },
              ],
            },
            message: '3 errors occurred',
            name: 'ValidationError',
          },
        });
      }
    );

    test('Cannot use same string for singularName and pluralName', async () => {
      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/content-types',
        body: {
          contentType: {
            displayName: 'same string',
            singularName: 'same-string',
            pluralName: 'same-string',
            attributes: {
              title: {
                type: 'string',
              },
            },
          },
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({
        error: {
          details: {
            errors: [
              {
                message: 'contentType: singularName and pluralName should be different',
                name: 'ValidationError',
                path: ['contentType'],
                value: {
                  displayName: 'same string',
                  singularName: 'same-string',
                  pluralName: 'same-string',
                  attributes: {
                    title: {
                      type: 'string',
                    },
                  },
                },
              },
            ],
          },
          message: 'contentType: singularName and pluralName should be different',
          name: 'ValidationError',
        },
      });
    });

    test('displayName, singularName and pluralName are required', async () => {
      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/content-types',
        body: {
          contentType: {
            draftAndPublish: true,
            attributes: {
              title: {
                type: 'string',
              },
            },
          },
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({
        error: {
          details: {
            errors: [
              {
                message: 'contentType.displayName is a required field',
                name: 'ValidationError',
                path: ['contentType', 'displayName'],
              },
              {
                message: 'contentType.singularName is a required field',
                name: 'ValidationError',
                path: ['contentType', 'singularName'],
              },
              {
                message: 'contentType.pluralName is a required field',
                name: 'ValidationError',
                path: ['contentType', 'pluralName'],
              },
              {
                message: 'contentType: singularName and pluralName should be different',
                name: 'ValidationError',
                path: ['contentType'],
                value: {
                  draftAndPublish: true,
                  attributes: {
                    title: {
                      type: 'string',
                    },
                  },
                },
              },
            ],
          },
          message: '4 errors occurred',
          name: 'ValidationError',
        },
      });
    });

    test('Returns the error message when the validation of a creation throws a native error', async () => {
      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/content-types',
        body: {
          contentType: {
            displayName: 'Native error',
            singularName: 'native-error',
            pluralName: 'native-errors',
            attributes: {
              title: {
                type: 'string',
                regex: '(',
              },
            },
          },
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toEqual({
        error: {
          name: 'SyntaxError',
          message: expect.stringContaining('Invalid regular expression'),
          details: {},
        },
      });
    });

    test('Returns a validation error when the attributes of an update are missing', async () => {
      const res = await rq({
        method: 'PUT',
        url: `/content-type-builder/content-types/${ctWithDpUID}`,
        body: {
          contentType: {
            kind: 'collectionType',
          },
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        error: {
          name: 'ValidationError',
          details: {
            errors: expect.arrayContaining([
              expect.objectContaining({
                path: ['contentType', 'attributes'],
                message: 'attributes.required',
              }),
            ]),
          },
        },
      });
    });

    test('Can edit displayName but singularName and pluralName are ignored', async () => {
      const uid: UID.ContentType = 'api::ct-with-dp.ct-with-dp';
      const previousBootId = await bootId(ctx.server);

      let res = await rq({
        method: 'PUT',
        url: `/content-type-builder/content-types/${uid}`,
        body: {
          contentType: {
            displayName: 'new displayName',
            singularName: 'ct-with-dp-new',
            pluralName: 'ct-with-dps-new',
            draftAndPublish: true,
            attributes: {
              title: {
                type: 'string',
              },
            },
          },
        },
      });
      expect(res.statusCode).toBe(201);

      rq = await waitForRestart(ctx.server, previousBootId);

      res = await rq({
        method: 'GET',
        url: `/content-type-builder/content-types/${uid}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchObject({
        data: {
          uid,
          schema: {
            displayName: 'new displayName',
            singularName: 'ct-with-dp', // no change
            pluralName: 'ct-with-dps',
            draftAndPublish: true,
            attributes: {
              title: {
                type: 'string',
              },
            },
          },
        },
      });
    });

    test('Returns a validation error when the attributes of an update are null', async () => {
      const res = await rq({
        method: 'PUT',
        url: `/content-type-builder/content-types/${ctWithDpUID}`,
        body: {
          contentType: {
            displayName: 'CT with DP',
            singularName: 'ct-with-dp',
            pluralName: 'ct-with-dps',
            attributes: null,
          },
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toMatchObject({ name: 'ValidationError' });
    });

    test('Answers 400 and keeps the schema when an update that keeps the kind fails to write', async () => {
      const before = await rq({
        method: 'GET',
        url: `/content-type-builder/content-types/${ctWithDpUID}`,
      });
      expect(before.statusCode).toBe(200);

      // A directory where the file of the new nested component must go makes its write fail
      // with EISDIR, and the builder rolls the files back
      const blockedCategory = path.join(ctx.app.dir, 'src', 'components', 'ctfail');
      fs.mkdirSync(path.join(blockedCategory, 'blocked.json'), { recursive: true });

      try {
        const res = await rq({
          method: 'PUT',
          url: `/content-type-builder/content-types/${ctWithDpUID}`,
          body: {
            contentType: {
              displayName: 'Refused displayName',
              singularName: 'ct-with-dp',
              pluralName: 'ct-with-dps',
              attributes: {
                ...before.body.data.schema.attributes,
                blocked: { type: 'component', repeatable: false, component: 'tmp-blocked' },
              },
            },
            components: [
              {
                tmpUID: 'tmp-blocked',
                category: 'ctfail',
                displayName: 'Blocked',
                icon: 'calendar',
                attributes: { label: { type: 'string' } },
              },
            ],
          },
        });

        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({ error: 'Invalid schema edition' });
      } finally {
        fs.rmSync(blockedCategory, { recursive: true, force: true });
      }

      await ctx.server.restart();
      rq = await createAdminRq(ctx.server);

      const after = await rq({
        method: 'GET',
        url: `/content-type-builder/content-types/${ctWithDpUID}`,
      });
      expect(after.body.data.schema.displayName).toBe(before.body.data.schema.displayName);
      expect(after.body.data.schema.attributes).not.toHaveProperty('blocked');
    });

    test('Keeps draftAndPublish when the update payload does not set it', async () => {
      const uid: UID.ContentType = 'api::ct-with-dp.ct-with-dp';
      const previousBootId = await bootId(ctx.server);

      let res = await rq({
        method: 'PUT',
        url: `/content-type-builder/content-types/${uid}`,
        body: {
          contentType: {
            displayName: 'new displayName',
            singularName: 'ct-with-dp',
            pluralName: 'ct-with-dps',
            attributes: {
              title: {
                type: 'string',
              },
            },
          },
        },
      });
      expect(res.statusCode).toBe(201);

      rq = await waitForRestart(ctx.server, previousBootId);

      res = await rq({
        method: 'GET',
        url: `/content-type-builder/content-types/${uid}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toMatchObject({
        data: {
          uid,
          schema: {
            draftAndPublish: true,
          },
        },
      });
    });

    test.each([
      ['kebab-case', 'kebab-cases', true],
      ['Kebab-case', 'Kebab-cases', false],
      ['kebab case', 'kebab cases', false],
      ['kebabCase', 'kebabCases', false],
      ['kebab@case', 'kebab@cases', false],
      ['my2space', 'my2spaces', true],
      ['2myspace', '2myspaces', false],
      ['my-3-space', 'my-3-spaces', true],
    ])('Are "%s" and "%s" valid: %s', async (singularName, pluralName, isExpectedValid) => {
      const previousBootId = await bootId(ctx.server);

      const res = await rq({
        method: 'POST',
        url: '/content-type-builder/content-types',
        body: {
          contentType: {
            displayName: 'same string',
            singularName,
            pluralName,
            attributes: {
              title: {
                type: 'string',
              },
            },
          },
        },
      });

      if (isExpectedValid) {
        expect(res.statusCode).toBe(201);
        rq = await waitForRestart(ctx.server, previousBootId);
      } else {
        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
          error: {
            name: 'ValidationError',
            message: expect.stringContaining('errors occurred'),
            details: {
              errors: expect.arrayContaining([
                expect.objectContaining({
                  message: expect.stringContaining('contentType.singularName is not in kebab case'),
                  name: 'ValidationError',
                  path: expect.arrayContaining(['contentType', 'singularName']),
                }),
                expect.objectContaining({
                  message: expect.stringContaining('contentType.pluralName is not in kebab case'),
                  name: 'ValidationError',
                  path: expect.arrayContaining(['contentType', 'pluralName']),
                }),
              ]),
            },
          },
        });
      }
    });
  });
});
