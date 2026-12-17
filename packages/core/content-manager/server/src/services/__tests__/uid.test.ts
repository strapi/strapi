import uidServiceLoader from '../uid';

describe('Test uid service', () => {
  describe('generateUIDField', () => {
    const baseStrapi = {
      getModel() {
        return this.contentTypes['my-model'];
      },
      documents() {
        return {
          find: async () => [],
          findMany: async () => [],
        };
      },
    } as any;

    test('Uses modelName if no targetField specified or set', async () => {
      const strapi = {
        ...baseStrapi,
        contentTypes: {
          'my-model': {
            modelName: 'myTestModel',
            kind: 'collectionType',
            attributes: {
              slug: {
                type: 'uid',
              },
            },
          },
        },
      } as any;
      const uidService = uidServiceLoader({ strapi });

      const uid = await uidService.generateUIDField({
        contentTypeUID: 'my-model',
        field: 'slug',
        data: {},
      } as any);

      expect(uid).toBe('my-test-model');
    });

    test('Calls findUniqueUID', async () => {
      const strapi = {
        ...baseStrapi,
        contentTypes: {
          'my-model': {
            modelName: 'myTestModel',
            attributes: {
              title: {
                type: 'string',
              },
              slug: {
                type: 'uid',
                targetField: 'title',
              },
            },
          },
        },
      } as any;
      const uidService = uidServiceLoader({ strapi });
      uidService.findUniqueUID = jest.fn(
        (v) =>
          new Promise((resolve) => {
            resolve(v as any);
          })
      );

      await uidService.generateUIDField({
        contentTypeUID: 'my-model',
        field: 'slug',
        data: {
          title: 'Test title',
        },
      } as any);

      await uidService.generateUIDField({
        contentTypeUID: 'my-model',
        field: 'slug',
        data: {},
      } as any);

      expect(uidService.findUniqueUID).toHaveBeenCalledTimes(2);
    });

    test('Uses targetField value for generation', async () => {
      const findMany = jest.fn(async () => {
        return [{ slug: 'test-title' }];
      });

      let strapi = {
        ...baseStrapi,
        contentTypes: {
          'my-model': {
            modelName: 'myTestModel',
            attributes: {
              title: {
                type: 'string',
              },
              slug: {
                type: 'uid',
                targetField: 'title',
              },
            },
          },
        },
        documents() {
          return {
            findMany,
          };
        },
      } as any;

      const uidService = uidServiceLoader({ strapi });

      const uid = await uidService.generateUIDField({
        contentTypeUID: 'my-model',
        field: 'slug',
        data: {
          title: 'Test title',
        },
      } as any);

      expect(uid).toBe('test-title-1');

      strapi = {
        ...strapi,
        documents: baseStrapi.documents,
      };

      const uidWithEmptyTarget = await uidService.generateUIDField({
        contentTypeUID: 'my-model',
        field: 'slug',
        data: {
          title: '',
        },
      } as any);

      expect(uidWithEmptyTarget).toBe('my-test-model');
    });

    test('Uses options for generation', async () => {
      const strapi = {
        ...baseStrapi,
        contentTypes: {
          'my-model': {
            modelName: 'myTestModel',
            attributes: {
              title: {
                type: 'string',
              },
              slug: {
                type: 'uid',
                targetField: 'title',
                options: { lowercase: false },
              },
            },
          },
        },
      } as any;
      const uidService = uidServiceLoader({ strapi });

      const uid = await uidService.generateUIDField({
        contentTypeUID: 'my-model',
        field: 'slug',
        data: {
          title: 'Test title',
        },
      } as any);

      expect(uid).toBe('Test-title');
    });

    test('Ignores minLength attribute (should be handle by the user)', async () => {
      const strapi = {
        ...baseStrapi,
        contentTypes: {
          'my-model': {
            modelName: 'myTestModel',
            attributes: {
              title: {
                type: 'string',
              },
              slug: {
                type: 'uid',
                targetField: 'title',
                minLength: 100,
              },
            },
          },
        },
      } as any;

      const uidService = uidServiceLoader({ strapi });

      const uid = await uidService.generateUIDField({
        contentTypeUID: 'my-model',
        field: 'slug',
        data: {
          title: 'Test UID',
        },
      } as any);

      expect(uid).toBe('test-uid');
    });

    test('Ignores maxLength attribute (should be handled user side)', async () => {
      const strapi = {
        ...baseStrapi,
        contentTypes: {
          'my-model': {
            modelName: 'myTestModel',
            attributes: {
              title: {
                type: 'string',
              },
              slug: {
                type: 'uid',
                targetField: 'title',
                maxLength: 10,
              },
            },
          },
        },
      } as any;

      const uidService = uidServiceLoader({ strapi });

      const uid = await uidService.generateUIDField({
        contentTypeUID: 'my-model',
        field: 'slug',
        data: {
          title: 'Test with a 999 very long title',
        },
      } as any);

      expect(uid).toBe('test-with-a-999-very-long-title');
    });

    test('Generates a UID using the default value if necessary', async () => {
      const strapi = {
        ...baseStrapi,
        contentTypes: {
          'my-model': {
            modelName: 'myTestModel',
            attributes: {
              slug: {
                type: 'uid',
                default: 'slug-default',
              },
            },
          },
        },
      } as any;
      const uidService = uidServiceLoader({ strapi });

      const uid = await uidService.generateUIDField({
        contentTypeUID: 'my-model',
        field: 'slug',
        data: {},
      } as any);

      expect(uid).toBe('slug-default');
    });

    describe('Target field value types', () => {
      const strapi = {
        ...baseStrapi,
        contentTypes: {
          'my-model': {
            modelName: 'myTestModel',
            attributes: {
              title: {
                type: 'string',
              },
              slug: {
                type: 'uid',
                targetField: 'title',
              },
            },
          },
        },
      } as any;

      test.each([
        ['a string', 'Test title', 'test-title'],
        ['an empty string', '', 'my-test-model'],
        ['a whitespace-only string', '   ', 'my-test-model'],
        ['a string of tabs and newlines', '\t\n', 'my-test-model'],
        ['a punctuation-only string', '!!!', 'my-test-model'],
        ['an emoji-only string', '\u{1F600}\u{1F389}', 'my-test-model'],
        ['a zero-width space', '\u200B', 'my-test-model'],
        ['an object', { a: 'b' }, 'my-test-model'],
        ['an array', ['x'], 'my-test-model'],
        ['a number', 42, 'my-test-model'],
        ['a boolean', true, 'my-test-model'],
        ['null', null, 'my-test-model'],
      ])('Handles the target value when it is %s', async (_label, title, expected) => {
        const uidService = uidServiceLoader({ strapi });

        const uid = await uidService.generateUIDField({
          contentTypeUID: 'my-model',
          field: 'slug',
          data: { title },
        } as any);

        expect(uid).toBe(expected);
      });

      test.each([
        ['a whitespace-only string', '   '],
        ['a punctuation-only string', '!!!'],
      ])(
        'Falls back to the attribute default when the target value is %s',
        async (_label, title) => {
          const uidService = uidServiceLoader({
            strapi: {
              ...strapi,
              contentTypes: {
                'my-model': {
                  ...strapi.contentTypes['my-model'],
                  attributes: {
                    ...strapi.contentTypes['my-model'].attributes,
                    slug: { type: 'uid', targetField: 'title', default: 'slug-default' },
                  },
                },
              },
            },
          });

          const uid = await uidService.generateUIDField({
            contentTypeUID: 'my-model',
            field: 'slug',
            data: { title },
          } as any);

          expect(uid).toBe('slug-default');
        }
      );
    });
  });

  describe('findUniqueUID', () => {
    const baseStrapi = {
      getModel() {
        return this.contentTypes['my-model'];
      },
      contentTypes: {
        'my-model': {
          modelName: 'myTestModel',
          attributes: {
            slug: {
              type: 'uid',
            },
          },
        },
      },
    } as any;

    test('Finds closest match', async () => {
      const findMany = jest.fn(async () => {
        return [
          { slug: 'my-test-model' },
          { slug: 'my-test-model-1' },
          // it finds the quickest match possible
          { slug: 'my-test-model-4' },
        ];
      });

      const strapi = {
        ...baseStrapi,
        documents() {
          return {
            findMany,
          };
        },
      } as any;

      const uidService = uidServiceLoader({ strapi });

      const uid = await uidService.findUniqueUID({
        contentTypeUID: 'my-model',
        field: 'slug',
        value: 'my-test-model',
      } as any);

      expect(uid).toBe('my-test-model-2');
    });

    test('Calls db find', async () => {
      const findMany = jest.fn(async () => {
        return [];
      });

      const strapi = {
        ...baseStrapi,
        documents() {
          return {
            findMany,
          };
        },
      } as any;

      const uidService = uidServiceLoader({ strapi });

      await uidService.findUniqueUID({
        contentTypeUID: 'my-model',
        field: 'slug',
        value: 'my-test-model',
        locale: 'en',
      } as any);

      expect(findMany).toHaveBeenCalledWith({
        filters: {
          slug: { $startsWith: 'my-test-model' },
        },
        locale: 'en',
        status: 'draft',
      });
    });
  });

  describe('CheckUIDAvailability', () => {
    test('Counts the data in db', async () => {
      const count = jest.fn(async () => 0);

      const strapi = {
        getModel() {
          return {
            modelName: 'myTestModel',
            kind: 'collectionType',
            attributes: {
              slug: {
                type: 'uid',
              },
            },
          };
        },
        documents() {
          return {
            count,
          };
        },
      } as any;

      const uidService = uidServiceLoader({ strapi });

      const isAvailable = await uidService.checkUIDAvailability({
        contentTypeUID: 'my-model',
        field: 'slug',
        value: 'my-test-model',
        locale: 'en',
      } as any);

      expect(count).toHaveBeenCalledWith({
        filters: {
          slug: 'my-test-model',
        },
        locale: 'en',
        status: 'draft',
      });
      expect(isAvailable).toBe(true);
    });
  });

  describe('With Draft & Publish', () => {
    const createStrapi = (entries: { documentId: string; slug: string; status: string }[]) => {
      const model = {
        modelName: 'myTestModel',
        options: { draftAndPublish: true },
        attributes: { title: { type: 'string' }, slug: { type: 'uid', targetField: 'title' } },
      };

      const find = async ({ filters, status }: any) =>
        entries.filter(
          (entry) =>
            entry.status === status &&
            entry.documentId !== filters.documentId?.$ne &&
            (typeof filters.slug === 'string'
              ? entry.slug === filters.slug
              : entry.slug.startsWith(filters.slug.$startsWith))
        );

      return {
        contentTypes: { 'my-model': model },
        getModel: () => model,
        documents: () => ({
          findMany: find,
          count: async (params: any) => (await find(params)).length,
        }),
      } as any;
    };

    const strapi = createStrapi([
      { documentId: 'doc-1', slug: 'first-post-1', status: 'draft' },
      { documentId: 'doc-1', slug: 'first-post', status: 'published' },
    ]);
    const params = { contentTypeUID: 'my-model', field: 'slug' } as any;

    test('A value used only by the published version of another document is taken', async () => {
      const uidService = uidServiceLoader({ strapi });

      expect(await uidService.checkUIDAvailability({ ...params, value: 'first-post' })).toBe(false);
      expect(
        await uidService.checkUIDAvailability({
          ...params,
          value: 'first-post',
          documentId: 'doc-2',
        })
      ).toBe(false);
      expect(await uidService.generateUIDField({ ...params, data: { title: 'First post' } })).toBe(
        'first-post-2'
      );
    });

    test('A value used only by the published version of the same document is available', async () => {
      const uidService = uidServiceLoader({ strapi });
      const documentId = 'doc-1';

      expect(
        await uidService.checkUIDAvailability({ ...params, value: 'first-post', documentId })
      ).toBe(true);
      expect(
        await uidService.generateUIDField({ ...params, data: { title: 'First post' }, documentId })
      ).toBe('first-post');
    });
  });
});
