import type { Core, Modules, Schema, UID } from '@strapi/types';

import { createAILocalizationsService, mergeUnsupportedFields } from '../ai-localizations';

describe('ai-localizations service', () => {
  describe('mergeUnsupportedFields', () => {
    const mockGetModel = (uid: UID.Schema): Schema.Schema | undefined => {
      const models: Record<string, unknown> = {
        'components.media-section': {
          modelType: 'component',
          uid: 'components.media-section',
          modelName: 'media-section',
          globalId: 'ComponentsMediaSection',
          category: 'blog',
          info: { displayName: 'Media Section' },
          attributes: {
            sectionTitle: { type: 'string' },
            sectionDescription: { type: 'text' },
            sectionImage: { type: 'media', multiple: false },
            sectionBackground: { type: 'enumeration', enum: ['white', 'gray', 'blue'] },
            isFullWidth: { type: 'boolean' },
          },
        },
        'components.seo': {
          modelType: 'component',
          uid: 'components.seo',
          modelName: 'seo',
          globalId: 'ComponentsSeo',
          category: 'blog',
          info: { displayName: 'SEO' },
          attributes: {
            metaTitle: { type: 'string' },
            ogImage: { type: 'media', multiple: false },
          },
        },
      };
      return models[uid] as Schema.Schema | undefined;
    };

    // Helper to create a mock schema from attributes
    const createMockSchema = (
      attributes: Record<string, Schema.Attribute.AnyAttribute>
    ): Schema.Schema => {
      return {
        modelType: 'contentType',
        kind: 'collectionType',
        uid: 'api::test.test',
        modelName: 'test',
        globalId: 'Test',
        info: { displayName: 'Test', singularName: 'test', pluralName: 'tests' },
        attributes,
      } as Schema.Schema;
    };

    describe('root-level unsupported fields', () => {
      const schemaAttributes = {
        title: { type: 'string' },
        content: { type: 'richtext' },
        featuredImage: { type: 'media', multiple: false },
        backgroundColor: { type: 'enumeration', enum: ['white', 'gray', 'blue'] },
        isFeatured: { type: 'boolean' },
        author: { type: 'relation', relation: 'oneToOne' },
      } as unknown as Record<string, Schema.Attribute.AnyAttribute>;

      const schema = createMockSchema(schemaAttributes);

      it('should preserve media fields from source document', async () => {
        const targetData = {
          title: 'Translated Title',
          content: 'Translated content',
        };
        const sourceDoc = {
          title: 'Original Title',
          content: 'Original content',
          featuredImage: { id: 1, url: '/image.jpg' },
        };

        const result = await mergeUnsupportedFields(targetData, sourceDoc, schema, mockGetModel);

        expect(result.title).toBe('Translated Title');
        expect(result.content).toBe('Translated content');
        expect(result.featuredImage).toEqual({ id: 1, url: '/image.jpg' });
      });

      it('should preserve boolean fields from source document', async () => {
        const targetData = {
          title: 'Translated Title',
        };
        const sourceDoc = {
          title: 'Original Title',
          isFeatured: true,
        };

        const result = await mergeUnsupportedFields(targetData, sourceDoc, schema, mockGetModel);

        expect(result.title).toBe('Translated Title');
        expect(result.isFeatured).toBe(true);
      });

      it('should preserve enumeration fields from source document', async () => {
        const targetData = {
          title: 'Translated Title',
        };
        const sourceDoc = {
          title: 'Original Title',
          backgroundColor: 'blue',
        };

        const result = await mergeUnsupportedFields(targetData, sourceDoc, schema, mockGetModel);

        expect(result.title).toBe('Translated Title');
        expect(result.backgroundColor).toBe('blue');
      });

      it('should preserve relation fields from source document', async () => {
        const targetData = {
          title: 'Translated Title',
        };
        const sourceDoc = {
          title: 'Original Title',
          author: { id: 5, name: 'John Doe' },
        };

        const result = await mergeUnsupportedFields(targetData, sourceDoc, schema, mockGetModel);

        expect(result.title).toBe('Translated Title');
        expect(result.author).toEqual({ id: 5, name: 'John Doe' });
      });

      it('should preserve multiple unsupported fields at once', async () => {
        const targetData = {
          title: 'Translated Title',
          content: 'Translated content',
        };
        const sourceDoc = {
          title: 'Original Title',
          content: 'Original content',
          featuredImage: { id: 1, url: '/image.jpg' },
          backgroundColor: 'blue',
          isFeatured: true,
          author: { id: 5 },
        };

        const result = await mergeUnsupportedFields(targetData, sourceDoc, schema, mockGetModel);

        expect(result.title).toBe('Translated Title');
        expect(result.content).toBe('Translated content');
        expect(result.featuredImage).toEqual({ id: 1, url: '/image.jpg' });
        expect(result.backgroundColor).toBe('blue');
        expect(result.isFeatured).toBe(true);
        expect(result.author).toEqual({ id: 5 });
      });

      it('should not overwrite existing unsupported fields in target', async () => {
        const targetData = {
          title: 'Translated Title',
          isFeatured: false, // Already set in target
        };
        const sourceDoc = {
          title: 'Original Title',
          isFeatured: true,
        };

        const result = await mergeUnsupportedFields(targetData, sourceDoc, schema, mockGetModel);

        expect(result.isFeatured).toBe(false); // Should keep target value
      });

      it('should handle null source document', async () => {
        const targetData = {
          title: 'Translated Title',
        };

        const result = await mergeUnsupportedFields(targetData, null, schema, mockGetModel);

        expect(result).toEqual({ title: 'Translated Title' });
      });

      it('should ignore system fields', async () => {
        const schemaWithSystemFields = {
          ...schemaAttributes,
          id: { type: 'integer' },
          documentId: { type: 'string' },
          createdAt: { type: 'datetime' },
        } as unknown as Record<string, Schema.Attribute.AnyAttribute>;

        const schemaWithSystem = createMockSchema(schemaWithSystemFields);

        const targetData = {
          title: 'Translated Title',
        };
        const sourceDoc = {
          id: 999,
          documentId: 'doc-123',
          createdAt: '2024-01-01',
          title: 'Original Title',
          isFeatured: true,
        };

        const result = await mergeUnsupportedFields(
          targetData,
          sourceDoc,
          schemaWithSystem,
          mockGetModel
        );

        expect(result.id).toBeUndefined();
        expect(result.documentId).toBeUndefined();
        expect(result.createdAt).toBeUndefined();
        expect(result.isFeatured).toBe(true);
      });
    });

    describe('nested component fields', () => {
      const schemaWithComponent = {
        title: { type: 'string' },
        seo: {
          type: 'component',
          component: 'components.seo',
          repeatable: false,
        },
      } as unknown as Record<string, Schema.Attribute.AnyAttribute>;

      const schema = createMockSchema(schemaWithComponent);

      it('should preserve unsupported fields in single component', async () => {
        const targetData = {
          title: 'Translated Title',
          seo: {
            metaTitle: 'Translated Meta',
          },
        };
        const sourceDoc = {
          title: 'Original Title',
          seo: {
            metaTitle: 'Original Meta',
            ogImage: { id: 1, url: '/og.jpg' },
          },
        };

        const result = await mergeUnsupportedFields(targetData, sourceDoc, schema, mockGetModel);

        expect(result.title).toBe('Translated Title');
        expect(result.seo.metaTitle).toBe('Translated Meta');
        expect(result.seo.ogImage).toEqual({ id: 1, url: '/og.jpg' });
      });

      it('should preserve unsupported fields from component even if not in target', async () => {
        const targetData = {
          title: 'Translated Title',
        };
        const sourceDoc = {
          title: 'Original Title',
          seo: {
            metaTitle: 'Original Meta',
            ogImage: { id: 1, url: '/og.jpg' },
          },
        };

        const result = await mergeUnsupportedFields(targetData, sourceDoc, schema, mockGetModel);

        // Only unsupported fields (media) should be preserved, not translatable text
        expect(result.seo.ogImage).toEqual({ id: 1, url: '/og.jpg' });
        expect(result.seo.metaTitle).toBeUndefined();
      });
    });

    describe('repeatable component fields', () => {
      const schemaWithRepeatable = {
        title: { type: 'string' },
        sections: {
          type: 'component',
          component: 'components.media-section',
          repeatable: true,
        },
      } as unknown as Record<string, Schema.Attribute.AnyAttribute>;

      const schema = createMockSchema(schemaWithRepeatable);

      it('should preserve unsupported fields in repeatable components', async () => {
        const targetData = {
          title: 'Translated Title',
          sections: [
            { sectionTitle: 'Translated Section 1', sectionDescription: 'Desc 1' },
            { sectionTitle: 'Translated Section 2', sectionDescription: 'Desc 2' },
          ],
        };
        const sourceDoc = {
          title: 'Original Title',
          sections: [
            {
              sectionTitle: 'Original Section 1',
              sectionDescription: 'Desc 1',
              sectionImage: { id: 1, url: '/img1.jpg' },
              sectionBackground: 'blue',
              isFullWidth: true,
            },
            {
              sectionTitle: 'Original Section 2',
              sectionDescription: 'Desc 2',
              sectionImage: { id: 2, url: '/img2.jpg' },
              sectionBackground: 'gray',
              isFullWidth: false,
            },
          ],
        };

        const result = await mergeUnsupportedFields(targetData, sourceDoc, schema, mockGetModel);

        expect(result.title).toBe('Translated Title');
        expect(result.sections).toHaveLength(2);

        // First section
        expect(result.sections[0].sectionTitle).toBe('Translated Section 1');
        expect(result.sections[0].sectionImage).toEqual({ id: 1, url: '/img1.jpg' });
        expect(result.sections[0].sectionBackground).toBe('blue');
        expect(result.sections[0].isFullWidth).toBe(true);

        // Second section
        expect(result.sections[1].sectionTitle).toBe('Translated Section 2');
        expect(result.sections[1].sectionImage).toEqual({ id: 2, url: '/img2.jpg' });
        expect(result.sections[1].sectionBackground).toBe('gray');
        expect(result.sections[1].isFullWidth).toBe(false);
      });

      it('should preserve unsupported fields from repeatable component even if not in target', async () => {
        const targetData = {
          title: 'Translated Title',
        };
        const sourceDoc = {
          title: 'Original Title',
          sections: [
            {
              sectionTitle: 'Section 1',
              sectionImage: { id: 1, url: '/img1.jpg' },
            },
          ],
        };

        const result = await mergeUnsupportedFields(targetData, sourceDoc, schema, mockGetModel);

        // Only unsupported fields (media) should be preserved, not translatable text
        expect(result.sections).toHaveLength(1);
        expect(result.sections[0].sectionImage).toEqual({ id: 1, url: '/img1.jpg' });
        expect(result.sections[0].sectionTitle).toBeUndefined();
      });

      it('should handle mismatched array lengths gracefully', async () => {
        const targetData = {
          title: 'Translated Title',
          sections: [
            { sectionTitle: 'Translated Section 1' },
            { sectionTitle: 'Translated Section 2' },
            { sectionTitle: 'Translated Section 3' }, // Extra item
          ],
        };
        const sourceDoc = {
          title: 'Original Title',
          sections: [
            { sectionTitle: 'Section 1', sectionImage: { id: 1 } },
            { sectionTitle: 'Section 2', sectionImage: { id: 2 } },
            // No third item in source
          ],
        };

        const result = await mergeUnsupportedFields(targetData, sourceDoc, schema, mockGetModel);

        expect(result.sections).toHaveLength(3);
        expect(result.sections[0].sectionImage).toEqual({ id: 1 });
        expect(result.sections[1].sectionImage).toEqual({ id: 2 });
        expect(result.sections[2].sectionTitle).toBe('Translated Section 3');
        expect(result.sections[2].sectionImage).toBeUndefined();
      });
    });

    describe('relation and media internal fields', () => {
      const mockGetModelWithRelationTarget = (uid: UID.Schema): Schema.Schema | undefined => {
        const models: Record<string, unknown> = {
          'api::author.author': {
            modelType: 'contentType',
            uid: 'api::author.author',
            modelName: 'author',
            globalId: 'Author',
            info: { displayName: 'Author', singularName: 'author', pluralName: 'authors' },
            attributes: {
              name: { type: 'string' },
              email: { type: 'string' },
            },
          },
          'plugin::upload.file': {
            modelType: 'contentType',
            uid: 'plugin::upload.file',
            modelName: 'file',
            globalId: 'UploadFile',
            info: { displayName: 'File', singularName: 'file', pluralName: 'files' },
            attributes: {
              name: { type: 'string' },
              url: { type: 'string' },
              mime: { type: 'string' },
              width: { type: 'integer' },
              height: { type: 'integer' },
            },
          },
        };
        return models[uid] as Schema.Schema | undefined;
      };

      it('should preserve all internal fields of relation objects (including id)', async () => {
        const schemaAttributes = {
          title: { type: 'string' },
          author: { type: 'relation', relation: 'manyToOne', target: 'api::author.author' },
        } as unknown as Record<string, Schema.Attribute.AnyAttribute>;

        const schema = createMockSchema(schemaAttributes);

        const targetData = {
          title: 'Translated Title',
        };
        const sourceDoc = {
          title: 'Original Title',
          author: { id: 5, name: 'John Doe', email: 'john@example.com' },
        };

        const result = await mergeUnsupportedFields(
          targetData,
          sourceDoc,
          schema,
          mockGetModelWithRelationTarget
        );

        expect(result.title).toBe('Translated Title');
        // All relation fields including id must be preserved intact
        expect(result.author).toEqual({ id: 5, name: 'John Doe', email: 'john@example.com' });
      });

      it('should preserve all internal fields of media objects (including id)', async () => {
        const schemaAttributes = {
          title: { type: 'string' },
          cover: { type: 'media', multiple: false },
        } as unknown as Record<string, Schema.Attribute.AnyAttribute>;

        const schema = createMockSchema(schemaAttributes);

        const targetData = {
          title: 'Translated Title',
        };
        const sourceDoc = {
          title: 'Original Title',
          cover: { id: 10, name: 'cover.jpg', url: '/uploads/cover.jpg', mime: 'image/jpeg' },
        };

        const result = await mergeUnsupportedFields(
          targetData,
          sourceDoc,
          schema,
          mockGetModelWithRelationTarget
        );

        expect(result.title).toBe('Translated Title');
        expect(result.cover).toEqual({
          id: 10,
          name: 'cover.jpg',
          url: '/uploads/cover.jpg',
          mime: 'image/jpeg',
        });
      });
    });

    describe('dynamic zone fields', () => {
      const schemaWithDynamicZone = {
        title: { type: 'string' },
        blocks: {
          type: 'dynamiczone',
          components: ['components.media-section', 'components.seo'],
        },
      } as unknown as Record<string, Schema.Attribute.AnyAttribute>;

      const schema = createMockSchema(schemaWithDynamicZone);

      it('should preserve unsupported fields in dynamic zone components', async () => {
        const targetData = {
          title: 'Translated Title',
          blocks: [
            {
              __component: 'components.media-section',
              sectionTitle: 'Translated Section',
            },
            {
              __component: 'components.seo',
              metaTitle: 'Translated Meta',
            },
          ],
        };
        const sourceDoc = {
          title: 'Original Title',
          blocks: [
            {
              __component: 'components.media-section',
              sectionTitle: 'Original Section',
              sectionImage: { id: 1, url: '/img.jpg' },
              sectionBackground: 'blue',
            },
            {
              __component: 'components.seo',
              metaTitle: 'Original Meta',
              ogImage: { id: 2, url: '/og.jpg' },
            },
          ],
        };

        const result = await mergeUnsupportedFields(targetData, sourceDoc, schema, mockGetModel);

        expect(result.title).toBe('Translated Title');
        expect(result.blocks[0].sectionTitle).toBe('Translated Section');
        expect(result.blocks[0].sectionImage).toEqual({ id: 1, url: '/img.jpg' });
        expect(result.blocks[0].sectionBackground).toBe('blue');
        expect(result.blocks[1].metaTitle).toBe('Translated Meta');
        expect(result.blocks[1].ogImage).toEqual({ id: 2, url: '/og.jpg' });
      });
    });
  });

  describe('generateDocumentLocalizations - issue #26579 (maxLength constraints)', () => {
    const MODEL = 'api::article.article' as UID.ContentType;

    const buildSchema = (): Schema.Schema =>
      ({
        modelType: 'contentType',
        uid: MODEL,
        modelName: 'article',
        globalId: 'Article',
        info: { displayName: 'Article', singularName: 'article', pluralName: 'articles' },
        options: { draftAndPublish: true },
        pluginOptions: { i18n: { localized: true } },
        attributes: {
          title: {
            type: 'string',
            pluginOptions: { i18n: { localized: true } },
          },
          description: {
            type: 'text',
            maxLength: 80,
            minLength: 10,
            pluginOptions: { i18n: { localized: true } },
          },
        },
      }) as unknown as Schema.Schema;

    const buildMockStrapi = (schema: Schema.Schema) => {
      const jobsService = { upsertJobForDocument: jest.fn().mockResolvedValue(undefined) };
      const settingsService = {
        getSettings: jest.fn().mockResolvedValue({ aiLocalizations: true }),
      };
      const contentTypesService = { isLocalizedContentType: jest.fn().mockReturnValue(true) };
      const localesService = {
        getDefaultLocale: jest.fn().mockResolvedValue('en'),
        find: jest.fn().mockResolvedValue([{ code: 'en' }, { code: 'pt-BR' }, { code: 'fr' }]),
      };

      const documentsApi = {
        findOne: jest.fn().mockResolvedValue({
          documentId: 'doc1',
          title: 'Some title',
          description: 'Some description',
        }),
        update: jest.fn().mockResolvedValue({}),
      };

      const generateTranslations = jest.fn();

      const mockStrapi = {
        getModel: jest.fn(() => schema),
        documents: jest.fn(() => documentsApi),
        plugins: {
          i18n: {
            services: {
              'ai-localization-jobs': jobsService,
              'ai-translations': {
                hasProvider: () => true,
                generateTranslations,
              },
              settings: settingsService,
              'content-types': contentTypesService,
              locales: localesService,
            },
          },
          'content-manager': {
            services: {
              'populate-builder': () => ({
                populateDeep: () => ({ build: async () => ({}) }),
              }),
            },
          },
        },
        ai: {
          admin: {
            isStrapiManagedAiEnabled: jest.fn(() => true),
            getAiToken: jest.fn().mockResolvedValue({ token: 'test-token' }),
          },
        },
        log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), http: jest.fn() },
      };

      return { mockStrapi, jobsService, documentsApi, generateTranslations };
    };

    afterEach(() => {
      jest.restoreAllMocks();
      delete (global as any).fetch;
      // global.strapi is a non-configurable accessor from unit-test-utils/jest-setup — cannot delete;
      // each test reassigns its mock.
    });

    it('forwards maxLength/minLength to the AI so translations can respect the limit', async () => {
      const schema = buildSchema();
      const { mockStrapi, generateTranslations } = buildMockStrapi(schema);

      (global as any).strapi = mockStrapi;

      generateTranslations.mockResolvedValue({
        localizations: [
          { locale: 'pt-BR', content: { title: 'Título', description: 'Descrição' } },
          { locale: 'fr', content: { title: 'Titre', description: 'Description' } },
        ],
      });

      const service = createAILocalizationsService({ strapi: mockStrapi as any });

      await service.generateDocumentLocalizations({
        model: MODEL,
        document: {
          documentId: 'doc1',
          locale: 'en',
          title: 'With Teltec Data support',
          description:
            'With Teltec Data support, this Brazilian publisher cut costs and improved a lot.',
        } as any,
      });

      expect(generateTranslations).toHaveBeenCalledTimes(1);
      const [input] = generateTranslations.mock.calls[0];

      expect(input.contentTypeSchema.description).toMatchObject({
        type: 'text',
        maxLength: 80,
        minLength: 10,
      });
    });

    it('persists valid locales even if another locale fails validation, and reports which locale failed', async () => {
      const schema = buildSchema();
      const { mockStrapi, jobsService, documentsApi, generateTranslations } =
        buildMockStrapi(schema);
      (global as any).strapi = mockStrapi;

      documentsApi.update.mockImplementation(async ({ locale }: { locale: string }) => {
        if (locale === 'fr') {
          throw new Error('description must be at most 80 characters');
        }
        return {};
      });

      generateTranslations.mockResolvedValue({
        localizations: [
          { locale: 'pt-BR', content: { title: 'Título', description: 'curto' } },
          {
            locale: 'fr',
            content: {
              title: 'Titre',
              description: 'a'.repeat(103), // exceeds maxLength 80
            },
          },
        ],
      });

      const errorSpy = mockStrapi.log.error;
      const service = createAILocalizationsService({ strapi: mockStrapi as any });

      await service.generateDocumentLocalizations({
        model: MODEL,
        document: {
          documentId: 'doc1',
          locale: 'en',
          title: 'A title',
          description: 'A source description that expands when translated.',
        } as any,
      });

      const updatedLocales = documentsApi.update.mock.calls.map((c: any[]) => c[0].locale);
      expect(updatedLocales).toContain('pt-BR');

      expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(/"fr".*80 characters/));

      const lastJobStatus = jobsService.upsertJobForDocument.mock.calls.at(-1)?.[0]?.status;
      expect(lastJobStatus).toBe('failed');
    });
  });

  /**
   * The document middleware hands the `next()` result of every `create` and `update` to
   * `generateDocumentLocalizations`. The document shapes below are what the document service
   * returns at runtime (getstarted app, SQLite):
   * - non-localized content types: `locale: null` (i18n adds the column to every content type)
   * - `update` of a document that does not exist: `null`
   * - `create`/`update` with a `fields` selection that leaves out `locale`: no `locale` key
   */
  describe('documents without a string locale', () => {
    const MODEL = 'api::article.article' as UID.ContentType;

    const schema = {
      modelType: 'contentType',
      kind: 'collectionType',
      uid: MODEL,
      modelName: 'article',
      globalId: 'Article',
      info: { displayName: 'Article', singularName: 'article', pluralName: 'articles' },
      options: { draftAndPublish: true },
      pluginOptions: { i18n: { localized: true } },
      attributes: {
        title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
      },
    } as unknown as Schema.Schema;

    const buildMockStrapi = ({
      isLocalizedContentType = true,
      defaultLocale = 'en',
    }: { isLocalizedContentType?: boolean; defaultLocale?: string | null } = {}) => {
      const jobsService = { upsertJobForDocument: jest.fn().mockResolvedValue(undefined) };
      const generateTranslations = jest.fn().mockResolvedValue({
        localizations: [{ locale: 'fr', content: { title: 'Titre' } }],
      });
      const documentsApi = {
        findOne: jest.fn().mockResolvedValue({ documentId: 'doc1', title: 'Title' }),
        update: jest.fn().mockResolvedValue({}),
      };
      const documents = Object.assign(
        jest.fn(() => documentsApi),
        { use: jest.fn() }
      );
      const aiLocalizationsService = {
        generateDocumentLocalizations: jest.fn().mockResolvedValue(undefined),
      };

      const mockStrapi = {
        getModel: jest.fn(() => schema),
        documents,
        plugins: {
          i18n: {
            services: {
              'ai-localization-jobs': jobsService,
              'ai-localizations': aiLocalizationsService,
              'ai-translations': { hasProvider: () => true, generateTranslations },
              settings: { getSettings: jest.fn().mockResolvedValue({ aiLocalizations: true }) },
              'content-types': {
                isLocalizedContentType: jest.fn().mockReturnValue(isLocalizedContentType),
              },
              locales: {
                getDefaultLocale: jest.fn().mockResolvedValue(defaultLocale),
                find: jest.fn().mockResolvedValue([{ code: 'en' }, { code: 'fr' }]),
              },
            },
          },
          'content-manager': {
            services: {
              'populate-builder': () => ({
                populateDeep: () => ({ build: async () => ({}) }),
              }),
            },
          },
        },
        log: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
      };

      (global as unknown as { strapi: unknown }).strapi = mockStrapi;
      const service = createAILocalizationsService({
        strapi: mockStrapi as unknown as Core.Strapi,
      });

      return {
        service,
        documents,
        jobsService,
        generateTranslations,
        documentsApi,
        aiLocalizationsService,
      };
    };

    describe('document middleware', () => {
      const runMiddleware = async (action: string, result: unknown) => {
        const { service, documents, aiLocalizationsService } = buildMockStrapi();
        service.setupMiddleware();

        const [middleware] = documents.use.mock.calls[0];
        const returned = await middleware(
          { action, contentType: { uid: MODEL }, uid: MODEL, params: {} },
          async () => result
        );

        return { returned, aiLocalizationsService };
      };

      it.each(['create', 'update'])(
        'hands the %s result to generateDocumentLocalizations as is',
        async (action) => {
          const result = { id: 1, documentId: 'doc1', locale: null };
          const { returned, aiLocalizationsService } = await runMiddleware(action, result);

          expect(returned).toBe(result);
          expect(aiLocalizationsService.generateDocumentLocalizations).toHaveBeenCalledWith({
            model: MODEL,
            document: result,
          });
        }
      );

      it.each([
        'findOne',
        'findFirst',
        'findMany',
        'count',
        'delete',
        'clone',
        'publish',
        'unpublish',
        'discardDraft',
      ])('does not generate localizations for %s', async (action) => {
        const { aiLocalizationsService } = await runMiddleware(action, { documentId: 'doc1' });

        expect(aiLocalizationsService.generateDocumentLocalizations).not.toHaveBeenCalled();
      });
    });

    describe('generateDocumentLocalizations', () => {
      it.each<{ name: string; isLocalizedContentType: boolean; document: unknown }>([
        {
          name: 'a document of a non-localized content type (locale: null)',
          isLocalizedContentType: false,
          document: { id: 1, documentId: 'doc1', name: 'Tag', locale: null },
        },
        {
          name: 'the null result of updating a missing document',
          isLocalizedContentType: true,
          document: null,
        },
        {
          name: 'a document selected with fields: [] (no locale key)',
          isLocalizedContentType: true,
          document: { id: 1, documentId: 'doc1' },
        },
        {
          name: 'a default-locale document selected with fields: ["title"] (no locale key)',
          isLocalizedContentType: true,
          document: { id: 1, documentId: 'doc1', title: 'Title' },
        },
      ])('does nothing for $name', async ({ isLocalizedContentType, document }) => {
        const { service, jobsService, generateTranslations, documentsApi } = buildMockStrapi({
          isLocalizedContentType,
        });

        await service.generateDocumentLocalizations({
          model: MODEL,
          document: document as Modules.Documents.AnyDocument,
        });

        expect(jobsService.upsertJobForDocument).not.toHaveBeenCalled();
        expect(generateTranslations).not.toHaveBeenCalled();
        expect(documentsApi.update).not.toHaveBeenCalled();
      });

      it('does nothing for a document without a string locale when no default locale is stored', async () => {
        const { service, jobsService, generateTranslations, documentsApi } = buildMockStrapi({
          defaultLocale: null,
        });

        await service.generateDocumentLocalizations({
          model: MODEL,
          document: { id: 1, documentId: 'doc1', title: 'Title', locale: null },
        });

        expect(jobsService.upsertJobForDocument).not.toHaveBeenCalled();
        expect(generateTranslations).not.toHaveBeenCalled();
        expect(documentsApi.update).not.toHaveBeenCalled();
      });

      it('still translates a document in the default locale', async () => {
        const { service, generateTranslations, documentsApi } = buildMockStrapi();

        await service.generateDocumentLocalizations({
          model: MODEL,
          document: { id: 1, documentId: 'doc1', title: 'Title', locale: 'en' },
        });

        expect(generateTranslations).toHaveBeenCalledWith(
          expect.objectContaining({ sourceLocale: 'en', targetLocales: ['fr'] })
        );
        expect(documentsApi.update).toHaveBeenCalledWith(
          expect.objectContaining({ documentId: 'doc1', locale: 'fr' })
        );
      });
    });
  });

  /**
   * A component or dynamic zone that is not localized is shared by every locale. Whatever the
   * translation writes to it, i18n copies to the other locales, the source one included.
   */
  describe('components and dynamic zones shared by all locales', () => {
    const MODEL: UID.ContentType = 'api::article.article';
    const BLOCK: UID.Component = 'shared.block';

    const localized = { i18n: { localized: true } };
    const notLocalized = { i18n: { localized: false } };

    const title = { type: 'string', pluginOptions: localized };
    const localizedBlock = { type: 'component', component: BLOCK, pluginOptions: localized };
    const sharedBlock = { type: 'component', component: BLOCK, pluginOptions: notLocalized };
    const sharedBlocks = { ...sharedBlock, repeatable: true };
    const sharedZone = { type: 'dynamiczone', components: [BLOCK], pluginOptions: notLocalized };
    const hiddenBlock = { ...sharedBlock, visible: false };
    const hiddenZone = { ...sharedZone, visible: false };

    const blockSchema = {
      modelType: 'component',
      uid: BLOCK,
      attributes: {
        text: { type: 'string' },
        flag: { type: 'boolean' },
        image: { type: 'media', multiple: false },
        nested: { type: 'component', component: 'shared.nested' },
        hiddenImage: { type: 'media', multiple: false, visible: false },
        hiddenNested: { type: 'component', component: 'shared.nested', visible: false },
      },
    };

    const nestedSchema = {
      modelType: 'component',
      uid: 'shared.nested',
      attributes: { label: { type: 'string' }, enabled: { type: 'boolean' } },
    };

    const fileSchema = {
      modelType: 'contentType',
      uid: 'plugin::upload.file',
      attributes: { url: { type: 'string' } },
    };

    /** A stored block. Its components have an id, unlike in the data to save. */
    const block = (text: string) => ({
      id: 1,
      text,
      flag: true,
      image: { id: 7, url: '/image.jpg' },
      nested: { id: 2, label: `${text} nested`, enabled: true },
      hiddenImage: { id: 8, url: '/hidden.jpg' },
      hiddenNested: { id: 3, label: `${text} hidden`, enabled: false },
    });

    const blockWithoutIds = (text: string) => ({
      text,
      flag: true,
      image: { id: 7, url: '/image.jpg' },
      nested: { label: `${text} nested`, enabled: true },
      hiddenImage: { id: 8, url: '/hidden.jpg' },
      hiddenNested: { label: `${text} hidden`, enabled: false },
    });

    const values: Record<string, unknown> = {
      title: 'Title',
      localizedBlock: block('Localized'),
      sharedBlock: block('Shared'),
      sharedBlocks: [block('Shared 1'), block('Shared 2')],
      sharedZone: [{ __component: BLOCK, ...block('Shared zone') }],
      hiddenBlock: block('Hidden'),
      hiddenZone: [{ __component: BLOCK, ...block('Hidden zone') }],
    };

    /** Translates a document with these attributes to French, and returns the data it saves. */
    const translate = async (
      attributes: Record<string, unknown>,
      { targetExists }: { targetExists: boolean }
    ) => {
      const models: Record<string, unknown> = {
        [MODEL]: {
          modelType: 'contentType',
          uid: MODEL,
          pluginOptions: localized,
          attributes,
        },
        [BLOCK]: blockSchema,
        'shared.nested': nestedSchema,
        'plugin::upload.file': fileSchema,
      };

      const document = (locale: string) => ({
        id: 1,
        documentId: 'doc1',
        locale,
        // The attributes order is the order the fields are read in
        ...Object.fromEntries(Object.keys(attributes).map((key) => [key, values[key]])),
      });

      const documentsApi = {
        findOne: jest.fn(async ({ locale }: { locale: string }) =>
          locale === 'en' || targetExists ? document(locale) : null
        ),
        update: jest.fn().mockResolvedValue({}),
      };

      const mockStrapi = {
        getModel: (uid: string) => models[uid],
        components: models,
        documents: () => documentsApi,
        plugins: {
          i18n: {
            services: {
              'ai-localization-jobs': { upsertJobForDocument: jest.fn() },
              'ai-translations': {
                hasProvider: () => true,
                // Sends back all it receives
                generateTranslations: async ({ content }: { content: unknown }) => ({
                  localizations: [{ locale: 'fr', content }],
                }),
              },
              settings: { getSettings: async () => ({ aiLocalizations: true }) },
              'content-types': { isLocalizedContentType: () => true },
              locales: {
                getDefaultLocale: async () => 'en',
                find: async () => [{ code: 'en' }, { code: 'fr' }],
              },
            },
          },
          'content-manager': {
            services: {
              'populate-builder': () => ({ populateDeep: () => ({ build: async () => ({}) }) }),
            },
          },
        },
        log: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
      };
      (global as unknown as { strapi: unknown }).strapi = mockStrapi;

      await createAILocalizationsService({
        strapi: mockStrapi as unknown as Core.Strapi,
      }).generateDocumentLocalizations({ model: MODEL, document: document('en') });

      expect(documentsApi.update).toHaveBeenCalledTimes(1);
      const [params] = documentsApi.update.mock.calls[0];
      expect(params).toMatchObject({ documentId: 'doc1', locale: 'fr' });
      return params.data;
    };

    it.each([
      ['a component before the localized one', { title, sharedBlock, localizedBlock }],
      ['a component after the localized one', { title, localizedBlock, sharedBlock }],
      ['a repeatable component', { title, sharedBlocks, localizedBlock }],
      ['a dynamic zone', { title, sharedZone, localizedBlock }],
      ['a component that is not visible', { title, hiddenBlock, localizedBlock }],
      ['a dynamic zone that is not visible', { title, hiddenZone, localizedBlock }],
    ])('does not write %s to a locale that exists', async (_, attributes) => {
      const data = await translate(attributes, { targetExists: true });

      expect(Object.keys(data).sort()).toEqual(['localizedBlock', 'title']);
    });

    it('copies them whole to a new locale, with what is not visible', async () => {
      const data = await translate(
        { title, sharedBlock, sharedBlocks, sharedZone, hiddenBlock, hiddenZone, localizedBlock },
        { targetExists: false }
      );

      expect(data).toEqual({
        title: 'Title',
        sharedBlock: blockWithoutIds('Shared'),
        sharedBlocks: [blockWithoutIds('Shared 1'), blockWithoutIds('Shared 2')],
        sharedZone: [{ __component: BLOCK, ...blockWithoutIds('Shared zone') }],
        hiddenBlock: blockWithoutIds('Hidden'),
        hiddenZone: [{ __component: BLOCK, ...blockWithoutIds('Hidden zone') }],
        localizedBlock: blockWithoutIds('Localized'),
      });
    });

    describe.each([
      { target: 'a locale that exists', targetExists: true },
      { target: 'a new locale', targetExists: false },
    ])('in $target', ({ targetExists }) => {
      it('keeps what the AI does not translate inside a localized component', async () => {
        const data = await translate({ sharedBlock, localizedBlock }, { targetExists });

        // Attributes of a component have no localized flag of their own
        expect(data.localizedBlock).toEqual(blockWithoutIds('Localized'));
      });
    });
  });
});
