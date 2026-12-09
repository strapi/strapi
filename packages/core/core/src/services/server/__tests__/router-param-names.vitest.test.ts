import Router from '@koa/router';
import { describe, expect, it } from 'vitest';
import type { Modules } from '@strapi/types';

/**
 * `Modules.Server.RouterParamName` types an entry of `layer.paramNames`. `@types/koa__router`
 * declares the keys of older `path-to-regexp` versions, so the type check of `createServer` cannot
 * prove this shape: it is checked here against the router at runtime.
 */
const paramNameFields = {
  name: true,
  prefix: true,
  suffix: true,
  pattern: true,
  modifier: true,
} satisfies Record<keyof Modules.Server.RouterParamName, true>;

const paramNamesOf = (path: string) => {
  const router = new Router();
  router.get(path, async () => {});

  return router.stack[0].paramNames;
};

describe('router param names', () => {
  it('are path-to-regexp 6 keys', () => {
    const [param] = paramNamesOf('/a/:id?');

    expect(Object.keys(param).sort()).toEqual(Object.keys(paramNameFields).sort());
    expect(param).toEqual({
      name: 'id',
      prefix: '/',
      suffix: '',
      pattern: '[^\\/#\\?]+?',
      modifier: '?',
    });
  });

  it('name an unnamed group by its index', () => {
    const [param] = paramNamesOf('/f/(.*)');

    expect(param).toMatchObject({ name: 0, pattern: '.*', modifier: '' });
  });
});
