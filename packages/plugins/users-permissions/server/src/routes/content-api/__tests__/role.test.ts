import { describe, expect, test } from 'vitest';

import createRoleRoutes from '../role';

const routes = createRoleRoutes();

const getBodySchema = (method: string, path: string) => {
  const route = routes.find((r) => r.method === method && r.path === path);
  const schema = route?.request?.body?.['application/json'];

  if (schema === undefined) {
    throw new Error(`No JSON body schema for ${method} ${path}`);
  }

  return schema;
};

describe('users-permissions content API role routes', () => {
  describe('POST /roles body', () => {
    const schema = getBodySchema('POST', '/roles');

    test('accepts a role without type (the service derives it from name)', () => {
      const result = schema.safeParse({ name: 'Editor', description: 'Can edit', permissions: {} });

      expect(result.error).toBeUndefined();
      expect(result.success).toBe(true);
    });

    test('accepts description: null', () => {
      const result = schema.safeParse({ name: 'Editor', description: null });

      expect(result.error).toBeUndefined();
      expect(result.success).toBe(true);
    });

    test('accepts an explicit type', () => {
      expect(schema.safeParse({ name: 'Editor', type: 'editor' }).success).toBe(true);
    });

    test('rejects a role without name', () => {
      expect(schema.safeParse({ description: 'Can edit' }).success).toBe(false);
    });
  });

  describe('PUT /roles/:role body', () => {
    const schema = getBodySchema('PUT', '/roles/:role');

    test('accepts description: null', () => {
      const result = schema.safeParse({ description: null });

      expect(result.error).toBeUndefined();
      expect(result.success).toBe(true);
    });

    test('accepts a partial update', () => {
      expect(schema.safeParse({ name: 'Editor' }).success).toBe(true);
    });
  });
});
