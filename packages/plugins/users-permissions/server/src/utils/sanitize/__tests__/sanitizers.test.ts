import { describe, expect, it, vi } from 'vitest';
import type { traverseEntity } from '@strapi/utils';
import { createStrapiMock } from '../../../../tests/utils';

import { sanitizeUserRelationFromRoleEntities, defaultSanitizeOutput } from '../sanitizers';

type Schema = Parameters<typeof traverseEntity>[1]['schema'];

describe('users-permissions sanitizers', () => {
  const schema = {
    modelType: 'contentType' as const,
    uid: 'plugin::users-permissions.role',
    attributes: {
      name: { type: 'string' as const },
      users: {
        type: 'relation' as const,
        relation: 'oneToMany',
        target: 'plugin::users-permissions.user',
      },
    },
  };
  const strapi = createStrapiMock({ getModel: vi.fn() });

  it.each([sanitizeUserRelationFromRoleEntities, defaultSanitizeOutput])(
    'supports direct and curried calls while removing role users',
    async (sanitize) => {
      const users = [{ id: 2 }];
      const entity = Object.freeze({ id: 1, name: 'Public', users });
      const expected = { id: 1, name: 'Public' };

      await expect(sanitize(strapi, schema, entity)).resolves.toEqual(expected);
      await expect(sanitize(strapi, schema)(entity)).resolves.toEqual(expected);
      expect(entity.users).toBe(users);
    }
  );

  describe('nested role entities', () => {
    const models: Record<string, Schema> = {
      'plugin::users-permissions.role': schema,
      'plugin::users-permissions.user': {
        modelType: 'contentType',
        uid: 'plugin::users-permissions.user',
        attributes: {
          username: { type: 'string' },
          role: {
            type: 'relation',
            relation: 'manyToOne',
            target: 'plugin::users-permissions.role',
          },
        },
      },
      'plugin::upload.file': {
        modelType: 'contentType',
        uid: 'plugin::upload.file',
        attributes: {
          name: { type: 'string' },
          related: { type: 'relation', relation: 'morphToMany' },
        },
      },
      'shared.byline': {
        modelType: 'component',
        uid: 'shared.byline',
        attributes: {
          writer: {
            type: 'relation',
            relation: 'oneToOne',
            target: 'plugin::users-permissions.user',
          },
        },
      },
      'api::article.article': {
        modelType: 'contentType',
        uid: 'api::article.article',
        attributes: {
          title: { type: 'string' },
          author: {
            type: 'relation',
            relation: 'manyToOne',
            target: 'plugin::users-permissions.user',
          },
          cover: { type: 'media' },
          byline: { type: 'component', component: 'shared.byline' },
          blocks: { type: 'dynamiczone', components: ['shared.byline'] },
        },
      },
    };
    const article = models['api::article.article'];
    const nestedStrapi = createStrapiMock({ getModel: vi.fn((uid: string) => models[uid]) });

    it('returns entities without role users as they are', async () => {
      const entity = {
        title: 'Hello',
        author: { username: 'jane', role: { name: 'Authenticated' } },
        cover: { name: 'cover.png' },
        byline: { writer: { username: 'joe' } },
        blocks: [{ __component: 'shared.byline', writer: null }],
      };

      await expect(defaultSanitizeOutput(nestedStrapi, article, entity)).resolves.toBe(entity);
    });

    it.each([
      ['a relation', { author: { username: 'jane', role: { name: 'A', users: [{ id: 1 }] } } }],
      ['a component', { byline: { writer: { role: { name: 'A', users: [{ id: 1 }] } } } }],
      [
        'a dynamic zone',
        { blocks: [{ __component: 'shared.byline', writer: { role: { name: 'A', users: [] } } }] },
      ],
      [
        'a morph relation',
        {
          cover: {
            name: 'cover.png',
            related: [{ __type: 'plugin::users-permissions.role', name: 'A', users: null }],
          },
        },
      ],
    ])('removes role users nested in %s', async (_, entity) => {
      const sanitized = await defaultSanitizeOutput(nestedStrapi, article, entity);

      expect(JSON.stringify(sanitized)).not.toContain('"users"');
      expect(JSON.stringify(entity)).toContain('"users"');
    });

    // `getModel` resolves any truthy `__type` / `__component`, as `traverseEntity` does.
    it.each([
      [
        'a morph item whose __type is an array',
        {
          cover: { related: [{ __type: ['plugin::users-permissions.role'], users: [{ id: 1 }] }] },
        },
      ],
      [
        'a morph item whose __type is an object',
        {
          cover: {
            related: [
              {
                __type: { toString: (): string => 'plugin::users-permissions.role' },
                users: [{ id: 1 }],
              },
            ],
          },
        },
      ],
      [
        'a dynamic zone item whose __component is an array',
        { blocks: [{ __component: ['shared.byline'], writer: { role: { users: [{ id: 1 }] } } }] },
      ],
    ])('removes role users from %s', async (_, entity) => {
      const sanitized = await defaultSanitizeOutput(nestedStrapi, article, entity);

      expect(sanitized).not.toBe(entity);
      expect(JSON.stringify(sanitized)).not.toContain('"users"');
    });
  });

  it('rejects, rather than throws, when reading a role users value fails', async () => {
    const entity = { id: 1, name: 'Public' };
    Object.defineProperty(entity, 'users', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });

    let result: Promise<unknown> | undefined;
    expect(() => {
      result = defaultSanitizeOutput(strapi, schema, entity);
    }).not.toThrow();
    await expect(result).rejects.toThrow('boom');
  });
});
