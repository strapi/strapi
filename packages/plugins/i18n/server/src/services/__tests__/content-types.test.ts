import type { Struct, UID } from '@strapi/types';
import { errors } from '@strapi/utils';
import contentTypesServiceFactory from '../content-types';

const {
  isLocalizedContentType,
  getValidLocale,
  getNonLocalizedAttributes,
  copyNonLocalizedAttributes,
  fillNonLocalizedAttributes,
  getNestedPopulateOfNonLocalizedAttributes,
} = contentTypesServiceFactory();

const { ApplicationError } = errors;

describe('content-types service', () => {
  describe('isLocalizedContentType', () => {
    test('Checks for the i18N option', () => {
      expect(isLocalizedContentType({ pluginOptions: { i18n: { localized: false } } })).toBe(false);
      expect(isLocalizedContentType({ pluginOptions: { i18n: { localized: true } } })).toBe(true);
    });

    test('Defaults to false', () => {
      expect(isLocalizedContentType({})).toBe(false);
      expect(isLocalizedContentType({ pluginOptions: {} })).toBe(false);
      expect(isLocalizedContentType({ pluginOptions: { i18n: {} } })).toBe(false);
    });
  });

  describe('getNonLocalizedAttributes', () => {
    test('Uses the pluginOptions to detect non localized fields', () => {
      expect(
        getNonLocalizedAttributes({
          uid: 'test-model',
          attributes: {
            title: {
              type: 'string',
              pluginOptions: {
                i18n: {
                  localized: true,
                },
              },
            },
            stars: {
              type: 'integer',
            },
            price: {
              type: 'integer',
            },
          },
        })
      ).toEqual(['stars', 'price']);
    });

    test('Consider relations to be always localized', () => {
      expect(
        getNonLocalizedAttributes({
          uid: 'test-model',
          attributes: {
            title: {
              type: 'string',
              pluginOptions: {
                i18n: {
                  localized: true,
                },
              },
            },
            stars: {
              type: 'integer',
            },
            price: {
              type: 'integer',
            },
            relation: {
              type: 'relation',
              relation: 'oneToOne',
              target: 'user',
            },
            secondRelation: {
              type: 'relation',
              relation: 'oneToMany',
              target: 'user',
            },
          },
        })
      ).toEqual(['stars', 'price']);
    });

    test('Consider locale, localizations & publishedAt as localized', () => {
      expect(
        getNonLocalizedAttributes({
          uid: 'test-model',
          attributes: {
            title: {
              type: 'string',
              pluginOptions: {
                i18n: {
                  localized: true,
                },
              },
            },
            stars: {
              type: 'integer',
            },
            price: {
              type: 'integer',
            },
            locale: {
              type: 'string',
              visible: false,
            },
            localizations: {
              type: 'relation',
              relation: 'oneToMany',
              target: 'test-model',
              visible: false,
            },
            publishedAt: {
              type: 'datetime',
              visible: false,
            },
          },
        })
      ).toEqual(['stars', 'price']);
    });

    test('Consider uid to always be localized', () => {
      expect(
        getNonLocalizedAttributes({
          attributes: {
            price: {
              type: 'integer',
            },
            slug: {
              type: 'uid',
            },
          },
        })
      ).toEqual(['price']);
    });
  });

  describe('getValidLocale', () => {
    test('set default locale if the provided one is nil', async () => {
      const getDefaultLocale = jest.fn(() => Promise.resolve('en'));
      global.strapi = {
        plugins: {
          i18n: {
            services: {
              locales: {
                getDefaultLocale,
              },
            },
          },
        },
      } as any;
      const locale = await getValidLocale(null);

      expect(locale).toBe('en');
    });

    test('set locale to the provided one if it exists', async () => {
      const findByCode = jest.fn(() => Promise.resolve('en'));
      global.strapi = {
        plugins: {
          i18n: {
            services: {
              locales: {
                findByCode,
              },
            },
          },
        },
      } as any;
      const locale = await getValidLocale('en');

      expect(locale).toBe('en');
    });

    test("throw if provided locale doesn't exist", async () => {
      const findByCode = jest.fn(() => Promise.resolve(undefined));
      global.strapi = {
        plugins: {
          i18n: {
            services: {
              locales: {
                findByCode,
              },
            },
          },
        },
      } as any;
      try {
        await getValidLocale('en');
      } catch (e: any) {
        expect(e instanceof ApplicationError).toBe(true);
        expect(e.message).toBe('Locale not found');
      }

      expect(findByCode).toHaveBeenCalledWith('en');
      expect.assertions(3);
    });

    test.each([[{ $ne: 'zz' }], [42], [true]])(
      'throw without looking up the locale if it is not a string (%j)',
      async (input) => {
        const findByCode = jest.fn(() => Promise.resolve({ code: 'en' }));
        const find = jest.fn(() => Promise.resolve([{ code: 'en' }]));
        global.strapi = {
          plugins: {
            i18n: {
              services: {
                locales: {
                  findByCode,
                  find,
                },
              },
            },
          },
        } as any;

        await expect(getValidLocale(input)).rejects.toThrow(
          new ApplicationError('Locale not found')
        );
        expect(findByCode).not.toHaveBeenCalled();
        expect(find).not.toHaveBeenCalled();
      }
    );

    describe('with a list of locales', () => {
      const setupLocales = () => {
        const findByCode = jest.fn(() => Promise.resolve({ code: 'en' }));
        const find = jest.fn(() => Promise.resolve([{ code: 'en' }, { code: 'fr' }]));
        global.strapi = {
          plugins: {
            i18n: {
              services: {
                locales: {
                  findByCode,
                  find,
                },
              },
            },
          },
        } as any;

        return { findByCode, find };
      };

      test('returns the list if every locale exists', async () => {
        const { find, findByCode } = setupLocales();

        await expect(getValidLocale(['en', 'fr'])).resolves.toEqual(['en', 'fr']);
        expect(find).toHaveBeenCalledWith();
        expect(findByCode).not.toHaveBeenCalled();
      });

      test('throw if one of the locales does not exist', async () => {
        setupLocales();

        await expect(getValidLocale(['en', 'de'])).rejects.toThrow(
          new ApplicationError('Locale not found')
        );
      });

      test.each([[[]], [['en', { $ne: 'zz' }]], [['en', ['fr']]], [['en', 1]]])(
        'throw without looking up the locales if the list is empty or holds a non string (%j)',
        async (input) => {
          const { find, findByCode } = setupLocales();

          await expect(getValidLocale(input)).rejects.toThrow(
            new ApplicationError('Locale not found')
          );
          expect(find).not.toHaveBeenCalled();
          expect(findByCode).not.toHaveBeenCalled();
        }
      );
    });
  });

  describe('copyNonLocalizedAttributes', () => {
    test('Does not copy locale, localizations & publishedAt', () => {
      const model = {
        attributes: {
          title: {
            type: 'string',
            pluginOptions: {
              i18n: { localized: true },
            },
          },
          price: {
            type: 'integer',
          },
          relation: {
            type: 'relation',
          },
          description: {
            type: 'string',
          },
          locale: {
            type: 'string',
            visible: false,
          },
          localizations: {
            collection: 'test-model',
            visible: false,
          },
          publishedAt: {
            type: 'datetime',
            visible: false,
          },
        },
      } as unknown as Struct.ContentTypeSchema;

      const input = {
        id: 1,
        title: 'My custom title',
        price: 25,
        relation: 1,
        description: 'My super description',
        locale: 'en',
        localizations: [1, 2, 3],
        publishedAt: '2021-03-18T09:47:37.557Z',
      };

      const result = copyNonLocalizedAttributes(model, input);
      expect(result).toStrictEqual({
        price: input.price,
        description: input.description,
      });
    });

    test('picks only non localized attributes', () => {
      const model = {
        attributes: {
          title: {
            type: 'string',
            pluginOptions: {
              i18n: { localized: true },
            },
          },
          price: {
            type: 'integer',
          },
          relation: {
            type: 'relation',
          },
          description: {
            type: 'string',
          },
        },
      } as unknown as Struct.ContentTypeSchema;

      const input = {
        id: 1,
        title: 'My custom title',
        price: 25,
        relation: 1,
        description: 'My super description',
      };

      const result = copyNonLocalizedAttributes(model, input);
      expect(result).toStrictEqual({
        price: input.price,
        description: input.description,
      });
    });

    test('Removes ids', () => {
      const compoModel = {
        attributes: {
          name: { type: 'string' },
        },
      };

      global.strapi = {
        components: {
          compo: compoModel,
        },
      } as any;

      const model = {
        attributes: {
          title: {
            type: 'string',
            pluginOptions: {
              i18n: { localized: true },
            },
          },
          price: {
            type: 'integer',
          },
          relation: {
            type: 'relation',
          },
          component: {
            type: 'component',
            component: 'compo',
          },
        },
      } as unknown as Struct.ContentTypeSchema;

      const input = {
        id: 1,
        title: 'My custom title',
        price: 25,
        relation: 1,
        component: {
          id: 2,
          name: 'Hello',
        },
      };

      const result = copyNonLocalizedAttributes(model, input);
      expect(result).toEqual({
        price: 25,
        component: {
          name: 'Hello',
        },
      });
    });
  });

  describe('fillNonLocalizedAttributes', () => {
    test('fill non localized attributes', () => {
      const entry = {
        a: 'a',
        b: undefined,
        c: null,
        d: 1,
        e: {},
        la: 'a',
        lb: undefined,
        lc: null,
        ld: 1,
        le: {},
      };

      const relatedEntry = {
        a: 'a',
        b: 'b',
        c: 'c',
        d: 'd',
        e: 'e',
        la: 'la',
        lb: 'lb',
        lc: 'lc',
        ld: 'ld',
        le: 'le',
      };

      const modelDef = {
        attributes: {
          a: {},
          b: {},
          c: {},
          d: {},
          e: {},
          la: { pluginOptions: { i18n: { localized: true } } },
          lb: { pluginOptions: { i18n: { localized: true } } },
          lc: { pluginOptions: { i18n: { localized: true } } },
          ld: { pluginOptions: { i18n: { localized: true } } },
          le: { pluginOptions: { i18n: { localized: true } } },
        },
      };

      const getModel = jest.fn(() => modelDef);
      global.strapi = { getModel } as any;

      fillNonLocalizedAttributes(entry, relatedEntry, { model: 'model' });

      expect(entry).toEqual({
        a: 'a',
        b: 'b',
        c: 'c',
        d: 1,
        e: {},
        la: 'a',
        lb: undefined,
        lc: null,
        ld: 1,
        le: {},
      });
    });

    it('fills empty arrays from the related entry (admin create-locale defaults)', () => {
      const entry = {
        name: 'fr',
        variants: [],
      };
      const relatedEntry = {
        name: 'en',
        variants: [{ name: 'keep-me' }],
      };
      const componentModel = {
        attributes: {
          name: { type: 'string' },
        },
      };
      const modelDef = {
        attributes: {
          name: { pluginOptions: { i18n: { localized: true } } },
          variants: {
            type: 'component',
            component: 'default.variant',
            repeatable: true,
            pluginOptions: { i18n: { localized: false } },
          },
        },
      };

      const getModel = jest.fn(() => modelDef);
      global.strapi = {
        getModel,
        components: { 'default.variant': componentModel },
      } as any;

      fillNonLocalizedAttributes(entry, relatedEntry, { model: 'model' });

      expect(entry.variants).toEqual([{ name: 'keep-me' }]);
      expect(entry.name).toBe('fr');
    });

    it('preserves explicit empty arrays for non-component attributes', () => {
      const modelDef = {
        attributes: {
          config: {
            type: 'json',
            pluginOptions: { i18n: { localized: false } },
          },
          gallery: {
            type: 'media',
            multiple: true,
            pluginOptions: { i18n: { localized: false } },
          },
        },
      };

      global.strapi = {
        getModel: jest.fn(() => modelDef),
        components: {},
      } as any;

      const entry = {
        config: [],
        gallery: [],
      };
      const relatedEntry = {
        config: [{ source: 'default-locale' }],
        gallery: [{ id: 42, name: 'default.jpg' }],
      };

      fillNonLocalizedAttributes(entry, relatedEntry, { model: 'model' });

      expect(entry).toEqual({
        config: [],
        gallery: [],
      });
    });

    it('deep-fills nested components when the parent component is present but nested keys are unset', () => {
      const innerModel = {
        attributes: {
          label: { type: 'string' },
        },
      };
      const midModel = {
        attributes: {
          heading: { type: 'string' },
          inners: {
            type: 'component',
            component: 'default.inner',
            repeatable: true,
          },
        },
      };
      const outerModel = {
        attributes: {
          name: { type: 'string' },
          mid: {
            type: 'component',
            component: 'default.mid',
            repeatable: false,
          },
        },
      };
      const modelDef = {
        attributes: {
          title: { pluginOptions: { i18n: { localized: true } } },
          profile: {
            type: 'component',
            component: 'default.outer',
            repeatable: false,
            pluginOptions: { i18n: { localized: false } },
          },
        },
      };

      const getModel = jest.fn(
        (uid: string) =>
          ({
            model: modelDef,
            'default.outer': outerModel,
            'default.mid': midModel,
            'default.inner': innerModel,
          })[uid]
      );
      global.strapi = {
        getModel,
        components: {
          'default.outer': outerModel,
          'default.mid': midModel,
          'default.inner': innerModel,
        },
      } as any;

      const entry = {
        title: 'fr',
        profile: { name: 'shared-name' },
      };
      const relatedEntry = {
        title: 'en',
        profile: {
          name: 'shared-name',
          mid: { heading: 'keep-heading', inners: [{ label: 'keep-inner' }] },
        },
      };

      fillNonLocalizedAttributes(entry, relatedEntry, { model: 'model' });

      expect(entry.profile).toEqual({
        name: 'shared-name',
        mid: { heading: 'keep-heading', inners: [{ label: 'keep-inner' }] },
      });
      expect(entry.title).toBe('fr');
    });

    it('deep-fills nested empty arrays inside a present non-localized component', () => {
      const innerModel = {
        attributes: {
          label: { type: 'string' },
        },
      };
      const outerModel = {
        attributes: {
          name: { type: 'string' },
          inners: {
            type: 'component',
            component: 'default.inner',
            repeatable: true,
          },
        },
      };
      const modelDef = {
        attributes: {
          profile: {
            type: 'component',
            component: 'default.outer',
            repeatable: false,
            pluginOptions: { i18n: { localized: false } },
          },
        },
      };

      global.strapi = {
        getModel: (uid: string) =>
          ({
            model: modelDef,
            'default.outer': outerModel,
            'default.inner': innerModel,
          })[uid],
        components: {
          'default.outer': outerModel,
          'default.inner': innerModel,
        },
      } as any;

      const entry = {
        profile: { name: 'shared-name', inners: [] },
      };
      const relatedEntry = {
        profile: {
          name: 'shared-name',
          inners: [{ label: 'keep-inner' }],
        },
      };

      fillNonLocalizedAttributes(entry, relatedEntry, { model: 'model' });

      expect(entry.profile.inners).toEqual([{ label: 'keep-inner' }]);
    });

    it('fills empty dynamic zones from the related entry', () => {
      const componentModel = {
        attributes: {
          name: { type: 'string' },
        },
      };
      const modelDef = {
        attributes: {
          title: { pluginOptions: { i18n: { localized: true } } },
          blocks: {
            type: 'dynamiczone',
            components: ['default.compo'],
            pluginOptions: { i18n: { localized: false } },
          },
        },
      };

      global.strapi = {
        getModel: jest.fn(() => modelDef),
        components: { 'default.compo': componentModel },
      } as any;

      const entry = {
        title: 'fr',
        blocks: [],
      };
      const relatedEntry = {
        title: 'en',
        blocks: [{ __component: 'default.compo', name: 'hero' }],
      };

      fillNonLocalizedAttributes(entry, relatedEntry, { model: 'model' });

      expect(entry.blocks).toEqual([{ __component: 'default.compo', name: 'hero' }]);
      expect(entry.title).toBe('fr');
    });

    it('preserves non-empty repeatable component payloads without positional merging', () => {
      const innerModel = {
        attributes: {
          label: { type: 'string' },
        },
      };
      const outerModel = {
        attributes: {
          name: { type: 'string' },
          inners: {
            type: 'component',
            component: 'default.inner',
            repeatable: true,
          },
        },
      };
      const modelDef = {
        attributes: {
          profiles: {
            type: 'component',
            component: 'default.outer',
            repeatable: true,
            pluginOptions: { i18n: { localized: false } },
          },
        },
      };

      global.strapi = {
        getModel: (uid: string) =>
          ({
            model: modelDef,
            'default.outer': outerModel,
            'default.inner': innerModel,
          })[uid],
        components: {
          'default.outer': outerModel,
          'default.inner': innerModel,
        },
      } as any;

      const entry = {
        profiles: [{ name: 'keep-parent', inners: [] }],
      };
      const relatedEntry = {
        profiles: [
          { name: 'old-parent', inners: [{ label: 'keep-inner' }] },
          { name: 'intentionally-removed', inners: [{ label: 'do-not-restore' }] },
        ],
      };

      fillNonLocalizedAttributes(entry, relatedEntry, { model: 'model' });

      expect(entry.profiles).toEqual([{ name: 'keep-parent', inners: [] }]);
    });

    it('preserves non-empty dynamic-zone payloads without positional merging', () => {
      const innerModel = {
        attributes: {
          label: { type: 'string' },
        },
      };
      const heroModel = {
        attributes: {
          name: { type: 'string' },
          inners: {
            type: 'component',
            component: 'default.inner',
            repeatable: true,
          },
        },
      };
      const otherModel = {
        attributes: {
          name: { type: 'string' },
        },
      };
      const modelDef = {
        attributes: {
          blocks: {
            type: 'dynamiczone',
            components: ['default.hero', 'default.other'],
            pluginOptions: { i18n: { localized: false } },
          },
        },
      };

      global.strapi = {
        getModel: (uid: string) =>
          ({
            model: modelDef,
            'default.hero': heroModel,
            'default.other': otherModel,
            'default.inner': innerModel,
          })[uid],
        components: {
          'default.hero': heroModel,
          'default.other': otherModel,
          'default.inner': innerModel,
        },
      } as any;

      const entry = {
        blocks: [
          { __component: 'default.hero', name: 'keep-parent', inners: [] },
          { __component: 'default.other', name: 'replacement' },
        ],
      };
      const relatedEntry = {
        blocks: [
          {
            __component: 'default.hero',
            name: 'old-parent',
            inners: [{ label: 'keep-inner' }],
          },
          {
            __component: 'default.hero',
            name: 'different-component',
            inners: [{ label: 'do-not-copy' }],
          },
        ],
      };

      fillNonLocalizedAttributes(entry, relatedEntry, { model: 'model' });

      expect(entry.blocks).toEqual([
        {
          __component: 'default.hero',
          name: 'keep-parent',
          inners: [],
        },
        { __component: 'default.other', name: 'replacement' },
      ]);
    });

    it('does nothing when the entry or the related entry is missing', () => {
      const getModel = jest.fn();
      global.strapi = { getModel } as any;

      expect(fillNonLocalizedAttributes(null, { name: 'en' }, { model: 'model' })).toBeUndefined();
      expect(fillNonLocalizedAttributes({ name: null }, null, { model: 'model' })).toBeUndefined();
      expect(getModel).not.toHaveBeenCalled();
    });

    it('does nothing when the model is unknown', () => {
      const entry = { name: null };
      global.strapi = { getModel: jest.fn(() => undefined) } as any;

      fillNonLocalizedAttributes(entry, { name: 'en' }, { model: 'missing' });

      expect(entry).toEqual({ name: null });
    });
  });

  describe('fillNonLocalizedAttributes - relations of the components', () => {
    const blockUid: UID.Component = 'shared.block';
    const teaserUid: UID.Component = 'shared.teaser';

    const block = {
      attributes: {
        heading: { type: 'string' },
        page: { type: 'relation', relation: 'manyToOne', target: 'api::page.page' },
        pages: { type: 'relation', relation: 'manyToMany', target: 'api::page.page' },
        related: { type: 'relation', relation: 'morphToMany' },
      },
    };
    const models: Record<string, unknown> = {
      article: {
        attributes: {
          shared: { type: 'component', component: blockUid, repeatable: false },
          blocks: { type: 'component', component: blockUid, repeatable: true },
          zone: { type: 'dynamiczone', components: [blockUid, teaserUid] },
        },
      },
      [blockUid]: block,
      [teaserUid]: block,
    };

    const draftA = { id: 1, documentId: 'a' };
    const publishedA = { id: 2, documentId: 'a' };
    const b = { id: 3, documentId: 'b' };

    const fill = (
      entry: Record<string, unknown>,
      relatedEntry: Record<string, unknown>,
      versions?: Record<string, unknown>[]
    ) => {
      fillNonLocalizedAttributes(entry, relatedEntry, { model: 'article', versions });

      return entry;
    };

    beforeEach(() => {
      global.strapi = { getModel: (uid: string) => models[uid], components: models } as any;
    });

    it.each([
      [undefined, b],
      [{}, b],
      [{ connect: [], disconnect: [] }, b],
      [{ disconnect: [{ documentId: 'b' }] }, { connect: [], disconnect: [{ documentId: 'b' }] }],
      [{ connect: [{ documentId: 'a' }] }, { connect: [{ documentId: 'a' }] }],
      [{ set: [] }, { set: [] }],
      [null, null],
      [1, 1],
      ['a', 'a'],
      [{ id: 1 }, { id: 1 }],
      [{ documentId: 'a' }, { documentId: 'a' }],
    ])('resolves a to-one relation sent as %j', (page, expected) => {
      expect(fill({ shared: { id: 7, page } }, { shared: { id: 7, page: b } })).toEqual({
        shared: { id: 7, page: expected },
      });
    });

    it.each([
      [undefined, [draftA, publishedA, b]],
      [{}, [draftA, publishedA, b]],
      [{ connect: [], disconnect: [] }, [draftA, publishedA, b]],
      [
        { connect: [{ documentId: 'c' }] },
        { connect: [draftA, publishedA, b, { documentId: 'c' }] },
      ],
      [{ connect: [{ documentId: 'a' }] }, { connect: [b, { documentId: 'a' }] }],
      [{ disconnect: [{ documentId: 'a' }] }, { connect: [b], disconnect: [{ documentId: 'a' }] }],
      [{ disconnect: [{ id: 1 }] }, { connect: [b], disconnect: [{ id: 1 }] }],
      [{ disconnect: ['a'] }, { connect: [b], disconnect: ['a'] }],
      [{ disconnect: 2 }, { connect: [b], disconnect: 2 }],
      [
        { disconnect: [{ id: { toString: 'x', valueOf: 'x' } }] },
        {
          connect: [draftA, publishedA, b],
          disconnect: [{ id: { toString: 'x', valueOf: 'x' } }],
        },
      ],
      [{ set: [] }, { set: [] }],
      [null, null],
      [[], []],
      [['c'], ['c']],
    ])('resolves a to-many relation sent as %j', (pages, expected) => {
      const relatedEntry = { shared: { id: 7, pages: [draftA, publishedA, b] } };

      expect(fill({ shared: { id: 7, pages } }, relatedEntry)).toEqual({
        shared: { id: 7, pages: expected },
      });
    });

    it.each([
      [{ connect: [], disconnect: [] }, [{ ...b, __type: 'api::page.page' }]],
      [{ connect: [{ documentId: 'a' }] }, { connect: [{ documentId: 'a' }] }],
      [{ disconnect: [{ documentId: 'b' }] }, { disconnect: [{ documentId: 'b' }] }],
    ])('resolves a polymorphic relation sent as %j', (related, expected) => {
      const relatedEntry = { shared: { id: 7, related: [{ ...b, __type: 'api::page.page' }] } };

      expect(fill({ shared: { id: 7, related } }, relatedEntry)).toEqual({
        shared: { id: 7, related: expected },
      });
    });

    it.each([
      ['disconnected', { disconnect: [{ id: 2 }] }, [b]],
      ['connected again', { connect: [{ id: 2 }] }, [b, { id: 2 }]],
    ])('finds a link %s by the row id of another version', (_change, pages, connect) => {
      const relatedEntry = { shared: { id: 7, pages: [draftA, b] } };
      const versions = [relatedEntry, { shared: null }, { shared: { id: 8, pages: [publishedA] } }];

      expect(fill({ shared: { id: 7, pages } }, relatedEntry, versions)).toEqual({
        shared: { id: 7, pages: { ...pages, connect } },
      });
    });

    it('keeps the connect of a component sent without the id of an existing one', () => {
      const pages = { connect: [{ documentId: 'a' }], disconnect: [] };

      expect(fill({ shared: { pages } }, { shared: { id: 7, pages: [b] } })).toEqual({
        shared: { pages },
      });
    });

    it('fills nothing in a single component that the related entry does not have', () => {
      const versions = [{ shared: { id: 7, page: b } }];

      expect(fill({ shared: { id: 7, heading: 'fr' } }, { shared: null }, versions)).toEqual({
        shared: { id: 7, heading: 'fr' },
      });
    });

    describe('list items', () => {
      const relatedEntry = {
        blocks: [{ id: 1, page: draftA }],
        zone: [{ __component: blockUid, id: 1, page: draftA }],
      };
      const versions = [
        relatedEntry,
        { blocks: [{ id: 2, page: publishedA }] },
        { blocks: [{ id: 3, page: b }] },
      ];

      it.each([
        ['the related entry', 1, { id: 1, page: draftA }],
        ['its published version', 2, { id: 2, page: publishedA }],
        ['another locale', '3', { id: '3', page: b }],
      ])('are filled when they have an id of %s', (_source, id, expected) => {
        expect(fill({ blocks: [{ id }] }, relatedEntry, versions).blocks).toEqual([expected]);
      });

      it.each([{ id: 4 }, {}, { id: null }, { id: { toString: 'x', valueOf: 'x' } }])(
        'are kept as sent when no version has their id (%j)',
        (item) => {
          expect(fill({ blocks: [{ ...item }] }, relatedEntry, versions).blocks).toEqual([item]);
        }
      );

      it('are not filled from another component with the same id', () => {
        const zone = [
          { __component: teaserUid, id: 1 },
          { __component: blockUid, id: 1 },
        ];

        expect(fill({ zone }, relatedEntry, versions).zone).toEqual([
          { __component: teaserUid, id: 1 },
          { __component: blockUid, id: 1, page: draftA },
        ]);
      });

      it('are only filled from the related entry without versions', () => {
        expect(fill({ blocks: [{ id: 2 }, { id: 1 }] }, relatedEntry).blocks).toEqual([
          { id: 2 },
          { id: 1, page: draftA },
        ]);
      });
    });
  });

  describe('getNestedPopulateOfNonLocalizedAttributes', () => {
    beforeAll(() => {
      const getModel = (model: string) =>
        ({
          'api::country.country': {
            attributes: {
              name: {
                type: 'string',
              },
              nonLocalizedName: {
                type: 'string',
                pluginOptions: {
                  i18n: {
                    localized: false,
                  },
                },
              },
              comp: {
                type: 'component',
                repeatable: false,
                component: 'basic.mycompo',
                pluginOptions: {
                  i18n: {
                    localized: false,
                  },
                },
              },
              dz: {
                type: 'dynamiczone',
                components: ['basic.mycompo', 'default.mydz'],
                pluginOptions: {
                  i18n: {
                    localized: false,
                  },
                },
              },
              myrelation: {
                type: 'relation',
                relation: 'manyToMany',
                target: 'api::category.category',
                inversedBy: 'addresses',
              },
            },
          },
          'basic.mycompo': {
            attributes: {
              title: {
                type: 'string',
              },
              image: {
                allowedTypes: ['images', 'files', 'videos'],
                type: 'media',
                multiple: false,
              },
            },
          },
          'default.mydz': {
            attributes: {
              name: {
                type: 'string',
              },
              picture: {
                type: 'media',
              },
            },
          },
        })[model];

      global.strapi = { getModel } as any;
    });

    test('Populate component, dz and media and not relations', () => {
      const result = getNestedPopulateOfNonLocalizedAttributes('api::country.country');

      expect(result).toEqual(['comp', 'dz', 'comp.image', 'dz.image', 'dz.picture']);
    });
  });
});
