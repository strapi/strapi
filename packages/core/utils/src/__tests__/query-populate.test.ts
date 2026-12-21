import { traverseQueryPopulate } from '../traverse';
import { removeRestrictedRelations } from '../sanitize/visitors';
import { createAPISanitizers } from '../sanitize';
import {
  defaultValidatePopulate,
  POPULATE_TRAVERSALS,
  FILTER_TRAVERSALS,
  SORT_TRAVERSALS,
  FIELDS_TRAVERSALS,
  validatePopulate,
} from '../validate/validators';

describe('traverseQueryPopulate', () => {
  global.strapi = {
    getModel() {},
  } as any;

  test('should not modify wildcard', async () => {
    const strapi = {
      getModel: jest.fn((uid) => {
        return {
          uid,
          attributes: {
            street: {
              type: 'string',
            },
          },
        };
      }),
      db: {
        metadata: {
          get: jest.fn(() => ({
            columnToAttribute: {
              address: 'address',
            },
          })),
        },
      },
    } as any;

    global.strapi = strapi;

    const query = await traverseQueryPopulate(jest.fn(), {
      schema: {
        kind: 'collectionType',
        attributes: {
          title: {
            type: 'string',
          },
          address: {
            type: 'relation',
            relation: 'oneToOne',
            target: 'api::address.address',
          },
          some: {
            type: 'relation',
            relation: 'ManyToMany',
            target: 'api::some.some',
          },
        },
      },
      getModel() {},
    })('*');

    expect(query).toEqual('*');
  });

  test('should return only selected populatable field', async () => {
    const strapi = {
      getModel: jest.fn((uid) => {
        return {
          uid,
          attributes: {
            street: {
              type: 'string',
            },
          },
        };
      }),
      db: {
        metadata: {
          get: jest.fn(() => ({
            columnToAttribute: {
              address: 'address',
            },
          })),
        },
      },
    } as any;

    global.strapi = strapi;

    const query = await traverseQueryPopulate(jest.fn(), {
      schema: {
        kind: 'collectionType',
        attributes: {
          title: {
            type: 'string',
          },
          address: {
            type: 'relation',
            relation: 'oneToOne',
            target: 'api::address.address',
          },
          some: {
            type: 'relation',
            relation: 'ManyToMany',
            target: 'api::some.some',
          },
        },
      },
      getModel() {},
    })('address');

    expect(query).toEqual('address');
  });

  describe('string-array populate naming the same relation bare and nested', () => {
    const models: Record<string, any> = {
      'api::page.page': {
        uid: 'api::page.page',
        kind: 'singleType',
        attributes: {
          title: { type: 'string' },
          results: {
            type: 'relation',
            relation: 'oneToMany',
            target: 'api::result.result',
          },
          // Attribute names that match keys inherited from Object.prototype
          constructor: {
            type: 'relation',
            relation: 'oneToMany',
            target: 'api::result.result',
          },
          toString: { type: 'media', multiple: false },
        },
      },
      'api::result.result': {
        uid: 'api::result.result',
        kind: 'collectionType',
        attributes: {
          label: { type: 'string' },
          imageMedia: { type: 'media', multiple: true },
          author: {
            type: 'relation',
            relation: 'manyToOne',
            target: 'api::author.author',
          },
        },
      },
      'api::author.author': {
        uid: 'api::author.author',
        kind: 'collectionType',
        attributes: {
          avatar: { type: 'media', multiple: false },
        },
      },
      'plugin::upload.file': {
        uid: 'plugin::upload.file',
        kind: 'collectionType',
        attributes: { name: { type: 'string' } },
      },
    };

    const traverse = (populate: string[]) =>
      traverseQueryPopulate(jest.fn(), {
        schema: models['api::page.page'],
        getModel: (uid: string) => models[uid],
      })(populate);

    test.each([
      ['nested path first', ['results.imageMedia', 'results'], ['results', 'results.imageMedia']],
      ['bare path first', ['results', 'results.imageMedia'], ['results', 'results.imageMedia']],
      [
        'deeper nested path first',
        ['results.author.avatar', 'results.author'],
        ['results.author', 'results.author.avatar'],
      ],
    ])('keeps the nested path whatever the order: %s', async (_label, populate, expected) => {
      expect(await traverse(populate)).toEqual(expected);
    });

    test.each([
      ['bare constructor', ['constructor'], ['constructor']],
      ['bare toString', ['toString'], ['toString']],
      ['nested constructor', ['constructor.imageMedia'], ['constructor.imageMedia']],
      [
        'nested constructor, then bare',
        ['constructor.imageMedia', 'constructor'],
        ['constructor', 'constructor.imageMedia'],
      ],
    ])(
      'keeps attributes named like Object.prototype keys: %s',
      async (_label, populate, expected) => {
        expect(await traverse(populate)).toEqual(expected);
      }
    );

    // As a sanitizer does when the caller can't read the relation's target
    const removeAuthor: Parameters<typeof traverseQueryPopulate>[0] = ({ key }, { remove }) => {
      if (key === 'author') {
        remove(key);
      }
    };

    const traverseWithoutAuthor = (populate: string[]) =>
      traverseQueryPopulate(removeAuthor, {
        schema: models['api::page.page'],
        getModel: (uid: string) => models[uid],
      })(populate);

    test.each([
      ['nested path first', ['results.author', 'results'], ['results']],
      ['bare path first', ['results', 'results.author'], ['results']],
      ['next to a kept sibling', ['results.author', 'results.imageMedia'], ['results.imageMedia']],
      // Not requested bare, so nothing is added back
      ['nested path only', ['results.author'], []],
    ])(
      'keeps a relation requested bare when its nested path is removed: %s',
      async (_label, populate, expected) => {
        expect(await traverseWithoutAuthor(populate)).toEqual(expected);
      }
    );

    describe('API sanitizer, for a caller who cannot read authors', () => {
      const sanitizePopulate = (populate: string[]) =>
        createAPISanitizers({ getModel: (uid: string) => models[uid] }).populate(
          populate,
          models['api::page.page'],
          { auth: {} }
        );

      beforeEach(() => {
        global.strapi.auth = {
          verify: jest.fn(async (_auth: unknown, { scope }: { scope: string }) => {
            if (scope.startsWith('api::author.author')) {
              throw new Error('Forbidden');
            }
          }),
        } as any;
      });

      afterEach(() => {
        delete (global.strapi as any).auth;
      });

      // Both passes (default sanitizer, then restricted relations) must keep the bare relation
      test.each([
        ['nested path first', ['results.author', 'results'], ['results']],
        ['bare path first', ['results', 'results.author'], ['results']],
        ['deeper nested path first', ['results.author.avatar', 'results'], ['results']],
        ['nested path only', ['results.author'], []],
        [
          'readable nested path',
          ['results.imageMedia', 'results'],
          ['results', 'results.imageMedia'],
        ],
      ])('%s', async (_label, populate, expected) => {
        expect(await sanitizePopulate(populate)).toEqual(expected);
      });
    });
  });

  test('should not recurse into component attribute named "filters" in nested populate context', async () => {
    // Regression test for issue #21338: when a component attribute is named "filters",
    // the traverse should NOT recurse into it when it's being used as a query keyword
    // in a nested populate context (parent is an attribute).
    const visitedKeys: string[] = [];

    const strapi = {
      getModel: jest.fn((uid) => {
        if (uid === 'api::vdp.vdp') {
          return {
            uid,
            attributes: {
              name: { type: 'string' },
              filters: { type: 'component', component: 'default.filter-compo' },
            },
          };
        }
        if (uid === 'default.filter-compo') {
          return {
            uid,
            attributes: {
              label: { type: 'string' },
            },
          };
        }
        return { uid, attributes: {} };
      }),
      db: {
        metadata: {
          get: jest.fn(() => ({
            columnToAttribute: {},
          })),
        },
      },
    } as any;

    global.strapi = strapi;

    const schema = {
      kind: 'collectionType',
      attributes: {
        title: { type: 'string' },
        searchResultsPage: {
          type: 'relation',
          relation: 'oneToOne',
          target: 'api::vdp.vdp',
        },
      },
    } as const;

    const ctx = {
      schema,
      getModel: strapi.getModel,
    } as const;

    await traverseQueryPopulate(({ key }) => {
      visitedKeys.push(key);
    }, ctx)({
      searchResultsPage: {
        filters: {
          publishedAt: { $null: true },
        },
      },
    });

    // The visitor should see 'searchResultsPage' and 'filters',
    // but should NOT recurse into the component and visit 'publishedAt'
    expect(visitedKeys).toContain('searchResultsPage');
    expect(visitedKeys).toContain('filters');
    expect(visitedKeys).not.toContain('publishedAt');
  });

  test('should work with filters attribute', async () => {
    expect.assertions(5);

    const strapi = {
      getModel: jest.fn((uid) => {
        return {
          uid,
          attributes: {
            filters: {
              type: 'string',
            },
          },
        };
      }),
      db: {
        metadata: {
          get: jest.fn(() => ({
            columnToAttribute: {
              address: 'address',
            },
          })),
        },
      },
    } as any;

    global.strapi = strapi;

    const schema = {
      kind: 'collectionType',
      attributes: {
        title: {
          type: 'string',
        },
        address: {
          type: 'relation',
          relation: 'oneToOne',
          target: 'api::address.address',
        },
      },
    } as const;

    const ctx = {
      schema,
      getModel: strapi.getModel,
    } as const;

    await traverseQueryPopulate(({ key, parent, attribute }) => {
      switch (key) {
        case 'address':
          // top level populate should not have parent
          expect(parent).toBeUndefined();
          expect(attribute).toBeDefined();
          break;
        case 'filters':
          // Parent information should be available
          expect(parent.key).toBe('address');
          expect(parent.attribute).not.toBeUndefined();
          expect(attribute).toBeDefined();
          break;
        default:
          break;
      }
    }, ctx)({
      address: {
        filters: {
          name: 'test',
        },
      },
    });
  });

  test.each([
    ['boolean populate', true],
    ['count populate', { count: true }],
  ])('allows visitors to remove morphToOne %s', async (_label, populateValue) => {
    const schema = {
      kind: 'collectionType' as const,
      attributes: {
        related: {
          type: 'relation' as const,
          relation: 'morphToOne' as const,
        },
      },
    };

    const result = await traverseQueryPopulate(
      ({ key }, { remove }) => {
        if (key === 'related') {
          remove(key);
        }
      },
      {
        schema,
        getModel: jest.fn(() => schema),
      }
    )({
      related: populateValue,
    });

    expect(result).toEqual({});
  });

  test('preserves authorized polymorphic fragments from string-array populate', async () => {
    const allowedModel = {
      uid: 'api::allowed.allowed',
      kind: 'collectionType' as const,
      attributes: {},
    };
    const deniedModel = {
      uid: 'api::denied.denied',
      kind: 'collectionType' as const,
      attributes: {},
    };
    const schema = {
      kind: 'collectionType' as const,
      attributes: {
        morphToOne: {
          type: 'relation' as const,
          relation: 'morphToOne' as const,
        },
        morphToMany: {
          type: 'relation' as const,
          relation: 'morphToMany' as const,
        },
      },
    };
    const auth = {};

    global.strapi = {
      auth: {
        verify(_auth: unknown, { scope }: { scope: string }) {
          if (scope === 'api::denied.denied.find') {
            throw new Error('Unauthorized');
          }
        },
      },
      contentTypes: {
        allowed: allowedModel,
        denied: deniedModel,
      },
    } as any;

    const result = await traverseQueryPopulate(removeRestrictedRelations(auth), {
      schema,
      getModel: jest.fn((uid) => {
        return uid === allowedModel.uid ? allowedModel : deniedModel;
      }),
    })(['morphToOne', 'morphToMany']);

    expect(result).toEqual({
      morphToOne: { on: { [allowedModel.uid]: true } },
      morphToMany: { on: { [allowedModel.uid]: true } },
    });
  });

  /**
   * When qs parses indexed populate keys beyond arrayLimit (default 100), populate is a plain
   * object with consecutive numeric string keys instead of an array. Validation runs on that
   * shape before convert-query-params — see #25632 / PR #25916.
   */
  describe('qs arrayLimit exceeded (indexed populate notation)', () => {
    const schema = {
      kind: 'collectionType' as const,
      attributes: {
        title: { type: 'string' as const },
        slug: { type: 'string' as const },
      },
    };

    const getModel = jest.fn(() => schema);

    const populateAsQsObject = Object.fromEntries(
      Array.from({ length: 101 }, (_, index) => [String(index), `field${index}`])
    );

    beforeEach(() => {
      global.strapi = { getModel } as any;
    });

    test('defaultValidatePopulate throws a clear arrayLimit error', async () => {
      await expect(
        defaultValidatePopulate({ schema, getModel }, populateAsQsObject)
      ).rejects.toThrow(
        'Too many populate entries (101). The maximum number of populate entries when using array notation is 100.'
      );
    });

    test('validatePopulate does not throw the misleading Invalid key 2 error', async () => {
      await expect(
        validatePopulate({ schema, getModel }, populateAsQsObject, {
          filters: FILTER_TRAVERSALS,
          sort: SORT_TRAVERSALS,
          fields: FIELDS_TRAVERSALS,
          populate: POPULATE_TRAVERSALS,
        })
      ).rejects.not.toThrow(/Invalid key 2/);
    });

    test('does not throw arrayLimit error when numeric-key object is within the limit', async () => {
      const populateWithinLimit = Object.fromEntries(
        Array.from({ length: 100 }, (_, index) => [String(index), `field${index}`])
      );

      await expect(
        defaultValidatePopulate({ schema, getModel }, populateWithinLimit)
      ).rejects.not.toThrow(/Too many populate entries/);
    });
  });
});
