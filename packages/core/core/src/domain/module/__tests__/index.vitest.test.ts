import { describe, expect, it } from 'vitest';

import type { Core } from '@strapi/types';

import { createModule } from '../index';
import { createConfigProvider } from '../../../services/config';

const strapi = {} as never;

describe('createModule', () => {
  it('gives each route-less module its own routes array', () => {
    const alpha = createModule('plugin::alpha', {}, strapi);
    const beta = createModule('plugin::beta', {}, strapi);

    expect(alpha.routes).toEqual([]);
    expect(beta.routes).toEqual([]);
    expect(alpha.routes).not.toBe(beta.routes);

    (alpha.routes as unknown as unknown[]).push({ method: 'GET', path: '/alpha' });

    expect(alpha.routes).toHaveLength(1);
    expect(beta.routes).toEqual([]);
  });

  it('keeps the routes a module declares', () => {
    const routes = { admin: { type: 'admin' as const, routes: [] } };
    const gamma = createModule('plugin::gamma', { routes }, strapi);

    expect(gamma.routes).toBe(routes);
  });

  it.each([
    'config',
    'controllers',
    'services',
    'contentTypes',
    'policies',
    'middlewares',
  ] as const)('gives each module that omits %s its own object', (key) => {
    const alpha: Record<string, unknown> = {};
    const beta: Record<string, unknown> = {};
    createModule('plugin::alpha', alpha, strapi);
    createModule('plugin::beta', beta, strapi);

    expect(alpha[key]).toEqual({});
    expect(alpha[key]).not.toBe(beta[key]);
  });

  it('keeps a config value set on one module out of the modules that omit config', () => {
    const config = createConfigProvider();
    const registries: Record<string, unknown> = { config };
    const add = () => undefined;
    const strapiWithConfig = {
      get: (name: string) => registries[name] ?? { add },
    } as unknown as Core.Strapi;

    createModule('plugin::alpha', {}, strapiWithConfig).load();
    createModule('plugin::beta', {}, strapiWithConfig).load();

    config.set('plugin::alpha.enabled', true);

    expect(config.get('plugin::alpha.enabled')).toBe(true);
    expect(config.get('plugin::beta.enabled')).toBeUndefined();
  });
});
