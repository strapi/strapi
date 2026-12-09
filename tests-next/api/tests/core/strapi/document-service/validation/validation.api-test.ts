// The Document Service is what this file tests: it calls it in the server, through `documents()`
// and the server script.
import path from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  documents,
  runInServer,
  scaffoldServerScript,
  stopAllServers,
  type DocumentMethod,
} from '@strapi/tests-shared';

import type { Fixture } from '../../utils/fixtures';
import resources from '../resources';
import { ARTICLE_UID, setupDocumentServiceApp, type DocumentServiceApp } from '../utils';

let ctx: DocumentServiceApp;

const setStrictParams = async (value: unknown) => {
  await runInServer(ctx.server, 'validation', 'setStrictParams', { value });
};

const findArticles = (params: Record<string, unknown>) =>
  documents<Fixture[]>(ctx.server, ARTICLE_UID, 'findMany', params);

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({
    name: 'document-service-validation-validation',
    resources,
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/validation.js'));
    },
  });
});

afterAll(stopAllServers);

describe('Document Service Validations', () => {
  beforeEach(async () => {
    // app-template enables api.documents.strictParams; reset so "default mode" cases match opt-out behavior
    await setStrictParams(undefined);
  });

  const methods: DocumentMethod[] = [
    'findMany',
    'findFirst',
    'findOne',
    'publish',
    'delete',
    'create',
    'unpublish',
    'clone',
    'update',
    'discardDraft',
    'count',
  ];

  // Publication actions reject calls without a documentId. A non-existent id keeps them
  // side-effect free (no entries match) while still exercising param validation.
  const methodsRequiringDocumentId = new Set<DocumentMethod>([
    'publish',
    'unpublish',
    'discardDraft',
  ]);

  const callMethod = (methodName: DocumentMethod, params: Record<string, unknown>) => {
    const args = methodsRequiringDocumentId.has(methodName)
      ? { documentId: 'validation-test-nonexistent', ...params }
      : params;

    return runInServer(ctx.server, 'validation', 'callDocuments', {
      uid: ARTICLE_UID,
      method: methodName,
      params: args,
    });
  };

  // Helper to verify result has correct type and basic structure
  const expectValidResult = (result: unknown, methodName: DocumentMethod) => {
    expect(result).toBeDefined();

    switch (methodName) {
      case 'findMany':
        expect(Array.isArray(result)).toBe(true);
        // If results exist, verify they're objects (basic structure check)
        if ((result as unknown[]).length > 0) {
          expect(typeof (result as unknown[])[0]).toBe('object');
        }
        break;
      case 'findFirst':
      case 'findOne':
        expect(result === null || typeof result === 'object').toBe(true);
        break;
      case 'count':
        expect(typeof result).toBe('number');
        expect(Number.isInteger(result)).toBe(true);
        expect(result).toBeGreaterThanOrEqual(0);
        break;
      case 'create':
        expect(typeof result).toBe('object');
        expect(result).not.toBeNull();
        break;
      case 'update':
        expect(result === null || typeof result === 'object').toBe(true);
        break;
      case 'delete':
      case 'clone':
      case 'publish':
      case 'unpublish':
      case 'discardDraft':
        expect(typeof result).toBe('object');
        expect(result).toHaveProperty('documentId');
        expect(result).toHaveProperty('entries');
        expect(Array.isArray((result as { entries: unknown }).entries)).toBe(true);
        break;
      default:
        expect(result).toBeDefined();
    }
  };

  describe.each(methods)('%s method', (methodName) => {
    describe('sort', () => {
      test('should not throw on existing attribute name', async () => {
        const result = await callMethod(methodName, { sort: 'title' });
        expectValidResult(result, methodName);
      });

      test('should not throw on private attribute', async () => {
        const result = await callMethod(methodName, { sort: 'private' });
        expectValidResult(result, methodName);
      });

      test('should not throw on password attribute', async () => {
        const result = await callMethod(methodName, { sort: 'password' });
        expectValidResult(result, methodName);
      });

      test('should not throw on existing nested (object) key', async () => {
        const result = await callMethod(methodName, {
          populate: { categories: { sort: { name: 'asc' } } },
        });
        expectValidResult(result, methodName);
      });

      test('should not throw on existing nested (dot separated) key', async () => {
        const result = await callMethod(methodName, {
          sort: 'categories.name',
          populate: 'categories',
        });
        expectValidResult(result, methodName);
      });

      test('should throw ValidationError on invalid key', async () => {
        await expect(callMethod(methodName, { sort: 'fakekey' })).rejects.toMatchObject({
          name: 'ValidationError',
        });
      });
    });

    describe('filters', () => {
      test('should not throw on existing attribute equality', async () => {
        const result = await callMethod(methodName, {
          filters: {
            title: 'Article1-Draft-EN',
          },
        });
        expectValidResult(result, methodName);
      });

      test('should not throw on private attribute', async () => {
        const result = await callMethod(methodName, {
          filters: {
            private: 'private',
          },
        });
        expectValidResult(result, methodName);
      });

      test('should not throw on password attribute', async () => {
        const result = await callMethod(methodName, {
          filters: {
            password: { $notNull: true },
          },
        });
        expectValidResult(result, methodName);
      });

      test('should not throw on existing nested conditions', async () => {
        const result = await callMethod(methodName, {
          filters: {
            title: {
              $not: {
                $contains: 'Article',
              },
            },
          },
        });
        expectValidResult(result, methodName);
      });

      test('should throw ValidationError on invalid key', async () => {
        await expect(
          callMethod(methodName, {
            filters: {
              fakekey: 'Hello World',
            },
          })
        ).rejects.toMatchObject({ name: 'ValidationError' });
      });
    });

    describe('fields', () => {
      test('should not throw on existing attribute equality', async () => {
        const result = await callMethod(methodName, {
          fields: ['title'],
        });
        expectValidResult(result, methodName);
      });

      test('should not throw on private attribute', async () => {
        const result = await callMethod(methodName, {
          fields: ['private'],
        });
        expectValidResult(result, methodName);
      });

      test('should not throw on password attribute', async () => {
        const result = await callMethod(methodName, {
          fields: ['password'],
        });
        expectValidResult(result, methodName);
      });

      test('should throw ValidationError on invalid key', async () => {
        await expect(
          callMethod(methodName, {
            fields: ['title', 'fakekey'],
          })
        ).rejects.toMatchObject({ name: 'ValidationError' });
      });

      test('should not throw on valid comma separated keys', async () => {
        const result = await callMethod(methodName, {
          fields: 'title,password,private',
        });
        expectValidResult(result, methodName);
      });

      test('should throw on invalid comma separated keys', async () => {
        await expect(callMethod(methodName, { fields: 'title,invalid' })).rejects.toMatchObject({
          name: 'ValidationError',
        });
      });
    });

    describe('populate', () => {
      test('should not throw on populatable attribute', async () => {
        const result = await callMethod(methodName, {
          populate: ['categories'],
        });
        expectValidResult(result, methodName);
      });

      test('should not throw on private attribute', async () => {
        const result = await callMethod(methodName, {
          populate: ['categories_private'],
        });
        expectValidResult(result, methodName);
      });

      test('should not throw on private attribute in nested populate fields', async () => {
        const result = await callMethod(methodName, {
          populate: { createdBy: { fields: ['email', 'password'] } },
        });
        expectValidResult(result, methodName);
      });

      test('should not throw on nested populate fields', async () => {
        const result = await callMethod(methodName, {
          populate: { categories: { fields: ['name'] } },
        });
        expectValidResult(result, methodName);
      });

      test('should not throw on wildcard *', async () => {
        const result = await callMethod(methodName, {
          populate: '*',
        });
        expectValidResult(result, methodName);
      });

      test('should not throw on dz (boolean)', async () => {
        const result = await callMethod(methodName, {
          populate: {
            identifiersDz: true,
          },
        });
        expectValidResult(result, methodName);
      });

      test('should not throw on dz - comp (boolean)', async () => {
        const result = await callMethod(methodName, {
          populate: {
            identifiersDz: {
              on: {
                'article.compo-unique-all': true,
              },
            },
          },
        });
        expectValidResult(result, methodName);
      });

      test('should not throw on dz', async () => {
        const result = await callMethod(methodName, {
          populate: {
            identifiersDz: {
              on: {
                'article.compo-unique-all': {
                  fields: ['ComponentTextShort'],
                },
              },
            },
          },
        });
        expectValidResult(result, methodName);
      });

      test('should not throw on nested wildcard populate', async () => {
        const result = await callMethod(methodName, {
          populate: {
            identifiersDz: {
              on: {
                'article.compo-unique-all': {
                  populate: '*',
                },
              },
            },
          },
        });
        expectValidResult(result, methodName);
      });

      // TODO: functionality is not yet implemented
      test('should throw ValidationError on invalid dz component', async () => {
        await expect(
          callMethod(methodName, {
            populate: {
              identifiersDz: {
                on: {
                  invalidkey: true,
                },
              },
            },
          })
        ).rejects.toMatchObject({ name: 'ValidationError' });
      });

      test('should throw ValidationError on non-populatable attribute', async () => {
        await expect(
          callMethod(methodName, {
            populate: ['title'],
          })
        ).rejects.toMatchObject({ name: 'ValidationError' });
      });

      test('should throw ValidationError on invalid key', async () => {
        await expect(
          callMethod(methodName, {
            populate: ['categories', 'fakekey'],
          })
        ).rejects.toMatchObject({ name: 'ValidationError' });
      });
    });

    /**
     * Lookup is an internal parameter used to filter by locale and status.
     * It should not be exposed to the public API.
     */
    describe('lookup', () => {
      test('should throw ValidationError', async () => {
        await expect(
          callMethod(methodName, {
            lookup: {
              title: 'Hello World',
            },
          })
        ).rejects.toMatchObject({ name: 'ValidationError' });
      });
    });
  });

  describe('Status validation', () => {
    describe('findMany method', () => {
      test('should accept valid status "published"', async () => {
        const result = await findArticles({ status: 'published' });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
      });

      test('should accept valid status "draft"', async () => {
        const result = await findArticles({ status: 'draft' });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
      });

      test('should pass through invalid status in default mode', async () => {
        // Should not throw - invalid params are passed through unchanged in default mode
        const result = await findArticles({ status: 'invalid' });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
      });

      test('should pass through non-string status in default mode', async () => {
        // Should not throw - invalid params are passed through unchanged in default mode
        const result = await findArticles({ status: 123 });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
      });
    });
  });

  describe('Locale validation', () => {
    describe('findMany method', () => {
      test('should accept valid string locale', async () => {
        const result = await findArticles({ locale: 'en' });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
      });

      test('should accept wildcard locale', async () => {
        const result = await findArticles({ locale: '*' });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
      });

      test('should accept valid BCP 47 locale formats', async () => {
        const validLocales = ['en', 'nl', 'en-US', 'ar-DZ', 'zh-Hans', 'pt-BR'];
        for (const locale of validLocales) {
          const result = await findArticles({ locale });
          expect(result).toBeDefined();
          expect(Array.isArray(result)).toBe(true);
        }
      });

      test('should accept locale with any case for language part (BCP 47 is case-insensitive)', async () => {
        const anyCaseLocales = ['EN', 'En', 'EN-US', 'en-us'];
        for (const locale of anyCaseLocales) {
          const result = await findArticles({ locale });
          expect(result).toBeDefined();
          expect(Array.isArray(result)).toBe(true);
        }
      });

      test('should pass through non-string locale in default mode', async () => {
        // Should not throw - invalid params are passed through unchanged in default mode
        const result = await findArticles({ locale: 123 });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
      });
    });
  });

  describe('Pagination validation', () => {
    describe('Page-based pagination', () => {
      test('should accept valid page and pageSize', async () => {
        const result = await findArticles({ page: 1, pageSize: 10 });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
      });

      test('should throw PaginationError for invalid page (non-integer) in default mode', async () => {
        // Even in default mode, downstream query transformation validates pagination
        await expect(findArticles({ page: 'invalid', pageSize: 10 })).rejects.toThrow(
          "Invalid 'page' parameter"
        );
      });

      test('should throw PaginationError for invalid page (less than 1) in default mode', async () => {
        // Even in default mode, downstream query transformation validates pagination
        await expect(findArticles({ page: 0, pageSize: 10 })).rejects.toThrow(
          "Invalid 'page' parameter"
        );
      });

      test('should throw PaginationError for invalid pageSize (non-integer) in default mode', async () => {
        // Even in default mode, downstream query transformation validates pagination
        await expect(findArticles({ page: 1, pageSize: 'invalid' })).rejects.toThrow(
          "Invalid 'pageSize' parameter"
        );
      });

      test('should throw PaginationError for invalid pageSize (less than 1) in default mode', async () => {
        // Even in default mode, downstream query transformation validates pagination
        await expect(findArticles({ page: 1, pageSize: 0 })).rejects.toThrow(
          "Invalid 'pageSize' parameter"
        );
      });

      test('should pass through string numbers in default mode', async () => {
        // Should not throw - invalid params are passed through unchanged in default mode
        const result = await findArticles({
          page: '2',
          pageSize: '20',
        });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
      });
    });

    describe('Offset-based pagination', () => {
      test('should accept valid start and limit', async () => {
        const result = await findArticles({ start: 0, limit: 10 });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
      });

      test('should accept limit of -1 (unlimited)', async () => {
        const result = await findArticles({ start: 0, limit: -1 });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
      });

      test('should throw Error for invalid start (non-integer) in default mode', async () => {
        // Even in default mode, downstream query transformation validates pagination
        await expect(findArticles({ start: 'invalid', limit: 10 })).rejects.toThrow(
          'convertStartQueryParams expected a positive integer'
        );
      });

      test('should throw Error for invalid start (negative) in default mode', async () => {
        // Even in default mode, downstream query transformation validates pagination
        await expect(findArticles({ start: -1, limit: 10 })).rejects.toThrow(
          'convertStartQueryParams expected a positive integer'
        );
      });

      test('should throw Error for invalid limit (non-integer) in default mode', async () => {
        // Even in default mode, downstream query transformation validates pagination
        await expect(findArticles({ start: 0, limit: 'invalid' })).rejects.toThrow(
          'convertLimitQueryParams expected a positive integer'
        );
      });

      test('should accept limit 0 in default mode (treated as valid by downstream)', async () => {
        // Note: limit: 0 is actually accepted by convertLimitQueryParams (0 is not < 0)
        // The database handles limit: 0 in its own way (likely as no limit or all results)
        // This test verifies that our validation doesn't interfere with this behavior
        const result = await findArticles({ start: 0, limit: 0 });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
      });
    });

    describe('Mixed pagination types', () => {
      test('should throw PaginationError for mixed pagination in default mode', async () => {
        // Even in default mode, downstream query transformation validates pagination
        // and throws PaginationError for mixed pagination types
        await expect(
          findArticles({
            page: 1,
            pageSize: 10,
            start: 0,
            limit: 20,
          })
        ).rejects.toThrow('Invalid pagination attributes');
      });
    });

    describe('withCount parameter', () => {
      test('should accept valid boolean withCount', async () => {
        const result = await findArticles({
          page: 1,
          pageSize: 10,
          withCount: true,
        });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
      });

      test('should pass through non-boolean withCount in default mode', async () => {
        // Should not throw - invalid params are passed through unchanged in default mode
        const result = await findArticles({
          page: 1,
          pageSize: 10,
          withCount: 'true',
        });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
      });
    });
  });

  describe('strictParams: true (validate)', () => {
    beforeEach(async () => {
      await setStrictParams(true);
    });

    afterAll(async () => {
      await setStrictParams(undefined);
    });

    describe('Status', () => {
      test('should throw ValidationError for invalid status', async () => {
        await expect(findArticles({ status: 'invalid' })).rejects.toMatchObject({
          name: 'ValidationError',
        });
      });

      test('should throw ValidationError for non-string status', async () => {
        await expect(findArticles({ status: 123 })).rejects.toMatchObject({
          name: 'ValidationError',
        });
      });

      test('should treat null and empty string status as undefined (no status)', async () => {
        const resultNull = await findArticles({ status: null });
        expect(resultNull).toBeDefined();
        expect(Array.isArray(resultNull)).toBe(true);

        const resultEmpty = await findArticles({ status: '' });
        expect(resultEmpty).toBeDefined();
        expect(Array.isArray(resultEmpty)).toBe(true);

        const resultNoStatus = await findArticles({});
        expect(resultNull).toEqual(resultNoStatus);
        expect(resultEmpty).toEqual(resultNoStatus);
      });

      test('should accept false to explicitly disable validation', async () => {
        await setStrictParams(false);
        const result = await findArticles({ status: 'invalid' });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
        await setStrictParams(undefined);
      });
    });

    describe('Locale', () => {
      test('should throw ValidationError for non-string locale', async () => {
        await expect(findArticles({ locale: 123 })).rejects.toMatchObject({
          name: 'ValidationError',
        });
      });

      test('should accept valid BCP 47 locale and wildcard', async () => {
        const resultStar = await findArticles({ locale: '*' });
        expect(resultStar).toBeDefined();
        expect(Array.isArray(resultStar)).toBe(true);

        const resultEn = await findArticles({ locale: 'en' });
        expect(resultEn).toBeDefined();
        expect(Array.isArray(resultEn)).toBe(true);

        const resultEnUs = await findArticles({ locale: 'en-US' });
        expect(resultEnUs).toBeDefined();
        expect(Array.isArray(resultEnUs)).toBe(true);

        const resultEnUppercase = await findArticles({ locale: 'EN' });
        expect(resultEnUppercase).toBeDefined();
        expect(Array.isArray(resultEnUppercase)).toBe(true);
      });

      test('should treat empty locale as undefined', async () => {
        const result = await findArticles({ locale: '' });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
        // Empty locale is normalized to undefined, so result should match findMany without locale
        const resultNoLocale = await findArticles({});
        expect(result).toEqual(resultNoLocale);
      });

      test('should throw ValidationError for invalid locale format (underscore)', async () => {
        await expect(findArticles({ locale: 'en_US' })).rejects.toMatchObject({
          name: 'ValidationError',
        });
        await expect(findArticles({ locale: 'en_US' })).rejects.toThrow(/BCP 47/);
      });

      test('should throw ValidationError for invalid locale format (single character)', async () => {
        await expect(findArticles({ locale: 'x' })).rejects.toMatchObject({
          name: 'ValidationError',
        });
      });

      test('should throw ValidationError for invalid locale format (invalid characters)', async () => {
        await expect(findArticles({ locale: 'en-US!' })).rejects.toMatchObject({
          name: 'ValidationError',
        });
      });

      test('should throw ValidationError for locale exceeding max length', async () => {
        const longLocale = `en-${'x'.repeat(35)}`;
        await expect(findArticles({ locale: longLocale })).rejects.toMatchObject({
          name: 'ValidationError',
        });
        await expect(findArticles({ locale: longLocale })).rejects.toThrow(/maximum length/);
      });
    });

    describe('Pagination', () => {
      test('should throw ValidationError for invalid page', async () => {
        await expect(findArticles({ page: 0, pageSize: 10 })).rejects.toMatchObject({
          name: 'ValidationError',
        });
      });

      test('should throw ValidationError for invalid pageSize', async () => {
        await expect(findArticles({ page: 1, pageSize: 0 })).rejects.toMatchObject({
          name: 'ValidationError',
        });
      });

      test('should throw ValidationError for invalid start', async () => {
        await expect(findArticles({ start: -1, limit: 10 })).rejects.toMatchObject({
          name: 'ValidationError',
        });
      });

      test('should throw ValidationError for invalid limit', async () => {
        await expect(findArticles({ start: 0, limit: 0 })).rejects.toMatchObject({
          name: 'ValidationError',
        });
      });

      test('should throw ValidationError for mixed pagination', async () => {
        await expect(
          findArticles({
            page: 1,
            pageSize: 10,
            start: 0,
            limit: 20,
          })
        ).rejects.toMatchObject({ name: 'ValidationError' });
      });

      test('should treat null and empty string pagination params as absent', async () => {
        const resultPageNull = await findArticles({
          page: null,
          pageSize: 10,
        });
        expect(resultPageNull).toBeDefined();
        expect(Array.isArray(resultPageNull)).toBe(true);

        const resultPageEmpty = await findArticles({
          page: 1,
          pageSize: '',
        });
        expect(resultPageEmpty).toBeDefined();
        expect(Array.isArray(resultPageEmpty)).toBe(true);

        const resultStartNull = await findArticles({
          start: null,
          limit: 10,
        });
        expect(resultStartNull).toBeDefined();
        expect(Array.isArray(resultStartNull)).toBe(true);
      });

      test('should treat null and empty string withCount as absent', async () => {
        const resultNull = await findArticles({
          page: 1,
          pageSize: 10,
          withCount: null,
        });
        expect(resultNull).toBeDefined();
        expect(Array.isArray(resultNull)).toBe(true);

        const resultEmpty = await findArticles({
          page: 1,
          pageSize: 10,
          withCount: '',
        });
        expect(resultEmpty).toBeDefined();
        expect(Array.isArray(resultEmpty)).toBe(true);
      });

      test('should accept withCount string "true" and "false" when strict (coerced from query params)', async () => {
        const resultTrue = await findArticles({
          page: 1,
          pageSize: 10,
          withCount: 'true',
        });
        expect(resultTrue).toBeDefined();
        expect(Array.isArray(resultTrue)).toBe(true);

        const resultFalse = await findArticles({
          page: 1,
          pageSize: 10,
          withCount: 'false',
        });
        expect(resultFalse).toBeDefined();
        expect(Array.isArray(resultFalse)).toBe(true);
      });

      test('should throw ValidationError for invalid withCount (e.g. number or non-boolean string)', async () => {
        await expect(
          findArticles({
            page: 1,
            pageSize: 10,
            withCount: 123,
          })
        ).rejects.toMatchObject({ name: 'ValidationError' });
        await expect(
          findArticles({
            page: 1,
            pageSize: 10,
            withCount: 'yes',
          })
        ).rejects.toMatchObject({ name: 'ValidationError' });
      });
    });
  });

  describe('Unrecognized root-level params (api.documents.strictParams)', () => {
    describe('strictParams: true', () => {
      afterEach(async () => {
        await setStrictParams(undefined);
      });

      test('should strip unrecognized root-level keys and succeed (content API may pass known-but-unused params)', async () => {
        await setStrictParams(true);

        const result = await findArticles({ where: { id: 1 } });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
        // 'where' is not in ALLOWED_DOCUMENT_ROOT_PARAM_KEYS so it was stripped; query ran with default params
      });

      test('should strip multiple unrecognized root-level keys and succeed', async () => {
        await setStrictParams(true);

        const result = await findArticles({
          foo: 'bar',
          baz: 123,
        });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
        // foo and baz are stripped; query ran with default params
      });

      test('should accept only allowed root-level params', async () => {
        await setStrictParams(true);

        const result = await findArticles({
          status: 'published',
          locale: 'en',
          filters: { title: { $containsi: 'Article' } },
        });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
      });

      test('should accept allowed params including publicationFilter, hasPublishedVersion and strip extra unrecognized keys', async () => {
        await setStrictParams(true);

        const result = await findArticles({
          status: 'draft',
          publicationFilter: 'never-published',
        });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);

        const resultLegacy = await findArticles({
          status: 'draft',
          hasPublishedVersion: false,
        });
        expect(resultLegacy).toBeDefined();
        expect(Array.isArray(resultLegacy)).toBe(true);

        const resultWithExtra = await findArticles({
          status: 'draft',
          publicationFilter: 'never-published',
          unrecognizedKey: 'value',
        });
        expect(resultWithExtra).toBeDefined();
        expect(Array.isArray(resultWithExtra)).toBe(true);
        // unrecognizedKey is stripped; query ran with status and publicationFilter only
      });

      test('should accept create with data param when strictParams is true', async () => {
        await setStrictParams(true);

        const doc = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
          data: { title: 'StrictParams create test' },
        });
        expect(doc).toBeDefined();
        expect(doc).toHaveProperty('documentId');
        expect(doc).toMatchObject({ title: 'StrictParams create test' });
      });

      test('should accept update with data param when strictParams is true', async () => {
        await setStrictParams(true);

        const created = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
          data: { title: 'Original' },
        });
        const updated = await documents<Fixture>(ctx.server, ARTICLE_UID, 'update', {
          documentId: created.documentId,
          data: { title: 'Updated under strictParams' },
        });
        expect(updated).toBeDefined();
        expect(updated).toMatchObject({ title: 'Updated under strictParams' });
      });
    });

    describe('strictParams: false / undefined (default)', () => {
      test('should pass through unrecognized root-level keys without throwing', async () => {
        await setStrictParams(false);
        const result = await findArticles({
          status: 'published',
          unknownParam: { nested: 1 },
        });
        expect(result).toBeDefined();
        expect(Array.isArray(result)).toBe(true);
        await setStrictParams(undefined);
      });

      test('should not apply unrecognized root-level keys to the query', async () => {
        await setStrictParams(false);

        const withKnownParamsOnly = await findArticles({
          status: 'published',
        });
        const withUnknownKey = await findArticles({
          status: 'published',
          unrecognizedKey: { restrict: 'value' },
        });

        expect(withKnownParamsOnly.length).toBe(withUnknownKey.length);
        const idsOnly = (arr: Fixture[]) => arr.map((d) => d.documentId).sort();
        expect(idsOnly(withUnknownKey)).toEqual(idsOnly(withKnownParamsOnly));

        await setStrictParams(undefined);
      });
    });
  });

  describe('strictParams config validation', () => {
    test('should throw ValidationError for non-boolean strictParams value', async () => {
      await setStrictParams('invalid');

      await expect(findArticles({})).rejects.toMatchObject({ name: 'ValidationError' });
      await expect(findArticles({})).rejects.toThrow(
        /Invalid config\.api\.documents\.strictParams value/
      );

      await setStrictParams(undefined);
    });

    test('should accept valid strictParams values (boolean or undefined)', async () => {
      const validValues = [undefined, false, true];

      for (const value of validValues) {
        await setStrictParams(value);

        // Should not throw when using a valid value
        await expect(findArticles({})).resolves.not.toThrow();
      }

      await setStrictParams(undefined);
    });
  });
});
