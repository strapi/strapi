import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { Core, Schema, Struct } from '@strapi/types';

import type { ContentTypeDefinition } from '../../domain/content-type';
import contentTypesRegistry from '../content-types';
import { markDatabaseModelsBuilt } from '../database-models';

const createStrapi = (environment = 'development') =>
  ({
    config: { get: (key: string) => (key === 'environment' ? environment : undefined) },
    log: { warn: vi.fn() },
  }) as unknown as Core.Strapi;

const definition = (singularName: string): ContentTypeDefinition => ({
  schema: {
    kind: 'collectionType',
    modelType: 'contentType',
    modelName: singularName,
    uid: `api::${singularName}.${singularName}`,
    globalId: singularName,
    collectionName: `${singularName}s`,
    info: { singularName, pluralName: `${singularName}s`, displayName: singularName },
    options: {},
    attributes: { title: { type: 'string' } },
  },
  actions: {},
  lifecycles: {},
});

const addTag = (schema: Struct.ContentTypeSchema) => {
  schema.attributes.tag = { type: 'string' };
  return schema;
};

const lateAddWarning = (uid: string) =>
  `[strapi] Content type "${uid}" was registered after Strapi built the database models at the start of the bootstrap phase: the registry lists it, but the database does not know it, so Strapi creates no table for it and its queries throw "Model ${uid} not found". Register it from a register function.`;

const lateExtendWarning = (uid: string) =>
  `[strapi] Database model change made by contentTypes.extend("${uid}") was registered after Strapi built the database models at the start of the bootstrap phase: the registry has the changed schema, but the database keeps the model it took at init, so none of the change reaches its tables, columns, indexes, foreign keys, defaults or search. Register it from a register function.`;

const setDescription = (schema: Struct.ContentTypeSchema) => {
  schema.info.description = 'Articles';
  return schema;
};

const addSummary = (schema: Struct.ContentTypeSchema) => {
  schema.attributes.summary = { type: 'text' };
  return schema;
};

const makeTitleText = (schema: Struct.ContentTypeSchema) => {
  schema.attributes.title = { type: 'text' };
  return schema;
};

const makeTitleUniqueAndPrivate = (schema: Struct.ContentTypeSchema) => {
  schema.attributes.title = { type: 'string', unique: true, private: true, required: true };
  return schema;
};

const setTitleColumn = (schema: Struct.ContentTypeSchema) => {
  schema.attributes.title = {
    type: 'string',
    column: { notNullable: true },
  } as Schema.Attribute.AnyAttribute;
  return schema;
};

const renameTitleColumn = (schema: Struct.ContentTypeSchema) => {
  schema.attributes.title = {
    type: 'string',
    columnName: 'headline',
  } as Schema.Attribute.AnyAttribute;
  return schema;
};

const addDynamicZoneComponent = (schema: Struct.ContentTypeSchema) => {
  schema.attributes.blocks = { type: 'dynamiczone', components: ['shared.quote', 'shared.media'] };
  return schema;
};

const keepUndefinedIndexes = (schema: Struct.ContentTypeSchema) => {
  schema.indexes = undefined;
  return schema;
};

const addIndex = (schema: Struct.ContentTypeSchema) => {
  schema.indexes = [{ name: 'articles_title_idx', columns: ['title'] }];
  return schema;
};

const renameCollection = (schema: Struct.ContentTypeSchema) => {
  schema.collectionName = 'blog_articles';
  return schema;
};

const addForeignKey = (schema: Struct.ContentTypeSchema) => {
  schema.foreignKeys = [
    {
      name: 'articles_author_fk',
      columns: ['author_id'],
      referencedTable: 'authors',
      referencedColumns: ['id'],
    },
  ];
  return schema;
};

describe('Content types registry', () => {
  beforeEach(() => {
    // createContentType reads the global app for the experimental firstPublishedAt flag
    vi.stubGlobal('strapi', createStrapi());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('before the database models are built', () => {
    test('adds and extends content types without a warning', () => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);

      contentTypes.add('api::article', { article: definition('article') });
      contentTypes.extend('api::article.article', addTag);

      expect(contentTypes.keys()).toEqual(['api::article.article']);
      expect(contentTypes.get('api::article.article').attributes.tag).toEqual({ type: 'string' });
      expect(strapi.log.warn).not.toHaveBeenCalled();
    });
  });

  describe('after the database models are built', () => {
    test('warns when draft and publish changes after the database models are built', () => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);
      contentTypes.add('api::article', { article: definition('article') });
      markDatabaseModelsBuilt(strapi);
      contentTypes.extend('api::article.article', (schema) => {
        schema.options = { ...schema.options, draftAndPublish: true };
        return schema;
      });
      expect(strapi.log.warn).toHaveBeenCalledWith(lateExtendWarning('api::article.article'));
    });

    test('does not warn when an unrelated content type option changes', () => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);
      contentTypes.add('api::article', { article: definition('article') });
      markDatabaseModelsBuilt(strapi);
      contentTypes.extend('api::article.article', (schema) => {
        schema.options = { ...schema.options, populateCreatorFields: true };
        return schema;
      });
      expect(strapi.log.warn).not.toHaveBeenCalled();
    });
    test('warns once per content type added, and still adds it', () => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);

      markDatabaseModelsBuilt(strapi);
      contentTypes.add('api::article', { article: definition('article') });

      expect(contentTypes.keys()).toEqual(['api::article.article']);
      expect(strapi.log.warn).toHaveBeenCalledTimes(1);
      expect(strapi.log.warn).toHaveBeenCalledWith(lateAddWarning('api::article.article'));

      contentTypes.add('api::tag', { tag: definition('tag') });

      expect(strapi.log.warn).toHaveBeenCalledTimes(2);
      expect(strapi.log.warn).toHaveBeenLastCalledWith(lateAddWarning('api::tag.tag'));
    });

    test('keeps throwing on a content type registered twice', () => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);

      contentTypes.add('api::article', { article: definition('article') });
      markDatabaseModelsBuilt(strapi);

      expect(() => contentTypes.add('api::article', { article: definition('article') })).toThrow(
        'Content-type api::article.article has already been registered.'
      );
      expect(strapi.log.warn).not.toHaveBeenCalled();
    });

    test('warns once per content type extended, and still extends it', () => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);

      contentTypes.add('api::article', { article: definition('article') });
      markDatabaseModelsBuilt(strapi);
      contentTypes.extend('api::article.article', addTag);
      contentTypes.extend('api::article.article', addSummary);

      expect(contentTypes.get('api::article.article').attributes.summary).toEqual({
        type: 'text',
      });
      expect(contentTypes.get('api::article.article').attributes.tag).toEqual({ type: 'string' });
      expect(strapi.log.warn).toHaveBeenCalledTimes(1);
      expect(strapi.log.warn).toHaveBeenCalledWith(lateExtendWarning('api::article.article'));
    });

    test('does not warn on an extend that changes no database input', () => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);

      contentTypes.add('api::article', { article: definition('article') });
      markDatabaseModelsBuilt(strapi);
      contentTypes.extend('api::article.article', setDescription);
      contentTypes.extend('api::article.article', makeTitleUniqueAndPrivate);

      expect(contentTypes.get('api::article.article').info.description).toBe('Articles');
      expect(contentTypes.get('api::article.article').attributes.title).toMatchObject({
        unique: true,
        private: true,
      });
      expect(strapi.log.warn).not.toHaveBeenCalled();
    });

    test.each([
      ['adds a component to a dynamic zone', addDynamicZoneComponent],
      ['sets an absent key to undefined', keepUndefinedIndexes],
    ])('does not warn on an extend that %s', (_, extendFn) => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);
      const article = definition('article');
      article.schema.attributes.blocks = { type: 'dynamiczone', components: ['shared.quote'] };

      contentTypes.add('api::article', { article });
      markDatabaseModelsBuilt(strapi);
      contentTypes.extend('api::article.article', extendFn);

      expect(strapi.log.warn).not.toHaveBeenCalled();
    });

    test.each([
      'type',
      'column',
      'columnType',
      'columnName',
      'relation',
      'target',
      'inversedBy',
      'mappedBy',
      'morphBy',
      'morphColumn',
      'joinTable',
      'joinColumn',
      'owner',
      'useJoinTable',
      'multiple',
      'component',
      'repeatable',
      'default',
      'searchable',
      'unstable_virtual',
    ])('warns on an extend that sets the attribute key %s', (key) => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);

      contentTypes.add('api::article', { article: definition('article') });
      markDatabaseModelsBuilt(strapi);
      contentTypes.extend('api::article.article', (schema) => {
        Object.assign(schema.attributes.title, { [key]: `changed ${key}` });
        return schema;
      });

      expect(strapi.log.warn).toHaveBeenCalledTimes(1);
      expect(strapi.log.warn).toHaveBeenCalledWith(lateExtendWarning('api::article.article'));
    });

    test.each(['collectionName', 'modelName', 'modelType', 'indexes', 'foreignKeys', 'lifecycles'])(
      'warns on an extend that sets the content type key %s',
      (key) => {
        const strapi = createStrapi();
        const contentTypes = contentTypesRegistry(strapi);

        contentTypes.add('api::article', { article: definition('article') });
        markDatabaseModelsBuilt(strapi);
        contentTypes.extend('api::article.article', (schema) => {
          Object.assign(schema, { [key]: `changed ${key}` });
          return schema;
        });

        expect(strapi.log.warn).toHaveBeenCalledTimes(1);
        expect(strapi.log.warn).toHaveBeenCalledWith(lateExtendWarning('api::article.article'));
      }
    );

    test('does not warn on an extend that keeps a default function', () => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);
      const article = definition('article');
      article.schema.attributes.slug = {
        type: 'string',
        default: () => 'slug',
      } as Schema.Attribute.AnyAttribute;

      contentTypes.add('api::article', { article });
      markDatabaseModelsBuilt(strapi);
      contentTypes.extend('api::article.article', setDescription);

      expect(strapi.log.warn).not.toHaveBeenCalled();
    });

    test('warns on an extend that sets lifecycles', () => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);

      contentTypes.add('api::article', { article: definition('article') });
      markDatabaseModelsBuilt(strapi);
      contentTypes.extend('api::article.article', (schema) => {
        Object.assign(schema, { lifecycles: { afterCreate() {} } });
        return schema;
      });

      expect(strapi.log.warn).toHaveBeenCalledTimes(1);
      expect(strapi.log.warn).toHaveBeenCalledWith(lateExtendWarning('api::article.article'));
    });

    test('warns on an extend that mutates a nested object in place', () => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);
      const article = definition('article');
      article.schema.attributes.title = {
        type: 'string',
        column: { notNullable: false },
      } as Schema.Attribute.AnyAttribute;

      contentTypes.add('api::article', { article });
      markDatabaseModelsBuilt(strapi);
      contentTypes.extend('api::article.article', (schema) => {
        const title = schema.attributes.title as { column: { notNullable: boolean } };
        title.column.notNullable = true;
        return schema;
      });

      expect(strapi.log.warn).toHaveBeenCalledTimes(1);
      expect(strapi.log.warn).toHaveBeenCalledWith(lateExtendWarning('api::article.article'));
    });

    test('warns only once for a content type added late, then extended late', () => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);

      markDatabaseModelsBuilt(strapi);
      contentTypes.add('api::article', { article: definition('article') });
      contentTypes.extend('api::article.article', addSummary);

      expect(strapi.log.warn).toHaveBeenCalledTimes(1);
      expect(strapi.log.warn).toHaveBeenCalledWith(lateAddWarning('api::article.article'));
    });

    test('does not warn on an extend that changes nothing', () => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);

      contentTypes.add('api::article', { article: definition('article') });
      markDatabaseModelsBuilt(strapi);
      contentTypes.extend('api::article.article', (schema) => schema);

      expect(strapi.log.warn).not.toHaveBeenCalled();
    });

    test.each([
      ['an attribute type', makeTitleText],
      ['an attribute column', setTitleColumn],
      ['an attribute column name', renameTitleColumn],
      ['the indexes', addIndex],
      ['the collection name', renameCollection],
      ['the foreign keys', addForeignKey],
    ])('warns on an extend that changes %s', (_, extendFn) => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);

      contentTypes.add('api::article', { article: definition('article') });
      markDatabaseModelsBuilt(strapi);
      contentTypes.extend('api::article.article', extendFn);

      expect(strapi.log.warn).toHaveBeenCalledTimes(1);
      expect(strapi.log.warn).toHaveBeenCalledWith(lateExtendWarning('api::article.article'));
    });

    test('keeps throwing on an unknown content type extended', () => {
      const strapi = createStrapi();
      const contentTypes = contentTypesRegistry(strapi);

      markDatabaseModelsBuilt(strapi);

      expect(() => contentTypes.extend('api::missing.missing', addTag)).toThrow(
        "Content-Type api::missing.missing doesn't exist"
      );
      expect(strapi.log.warn).not.toHaveBeenCalled();
    });

    test('does not warn outside the development environment', () => {
      const strapi = createStrapi('production');
      const contentTypes = contentTypesRegistry(strapi);

      markDatabaseModelsBuilt(strapi);
      contentTypes.add('api::article', { article: definition('article') });
      contentTypes.extend('api::article.article', addTag);

      expect(contentTypes.get('api::article.article').attributes.tag).toEqual({ type: 'string' });
      expect(strapi.log.warn).not.toHaveBeenCalled();
    });
  });
});
