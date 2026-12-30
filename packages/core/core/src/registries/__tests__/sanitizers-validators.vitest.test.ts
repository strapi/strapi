import { describe, expect, it, vi } from 'vitest';
import { acceptsOptions } from '@strapi/utils';

import sanitizersRegistry from '../sanitizers';
import validatorsRegistry from '../validators';

describe.each([
  ['sanitizers', sanitizersRegistry],
  ['validators', validatorsRegistry],
])('%s registry', (_name, createRegistry) => {
  it('stores a function as given by default, so it is called with the schema alone', () => {
    const registry = createRegistry();

    registry.set('content-api.input', []);
    const fn = vi.fn();

    registry.add('content-api.input', fn);

    expect(registry.get('content-api.input')).toEqual([fn]);
    expect(acceptsOptions(registry.get('content-api.input')[0])).toBe(false);
  });

  it('marks a function registered with withOptions, and still calls it', () => {
    const registry = createRegistry();

    registry.set('content-api.input', []);
    const fn = vi.fn(() => 'result');

    registry.add('content-api.input', fn, { withOptions: true });

    const [registered] = registry.get('content-api.input') as Array<(...args: any[]) => unknown>;

    expect(acceptsOptions(registered)).toBe(true);
    expect(registered('schema', { action: 'find' })).toBe('result');
    expect(fn).toHaveBeenCalledWith('schema', { action: 'find' });
  });
});
