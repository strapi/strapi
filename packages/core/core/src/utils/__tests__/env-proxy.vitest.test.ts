import { describe, expect, test } from 'vitest';

import { getNodeEnvProxy } from '../env-proxy';

const PROXY = 'http://proxy.test:3128';
const on = { NODE_USE_ENV_PROXY: '1' };
const proxyFor = (url: string, env: NodeJS.ProcessEnv, execArgv: string[] = []) =>
  getNodeEnvProxy(new URL(url), env, execArgv);

describe('getNodeEnvProxy', () => {
  test("is undefined when Node's proxy support is off", () => {
    expect(proxyFor('http://example.com', { HTTP_PROXY: PROXY })).toBeUndefined();
  });

  test('is on with NODE_USE_ENV_PROXY, --use-env-proxy or NODE_OPTIONS', () => {
    expect(proxyFor('http://example.com', { ...on, HTTP_PROXY: PROXY })).toBe(PROXY);
    expect(proxyFor('http://example.com', { HTTP_PROXY: PROXY }, ['--use-env-proxy'])).toBe(PROXY);
    expect(
      proxyFor('http://example.com', { HTTP_PROXY: PROXY, NODE_OPTIONS: '--use-env-proxy' })
    ).toBe(PROXY);
  });

  test('uses the proxy of the scheme, and the http proxy for https when none is set', () => {
    const env = { ...on, HTTPS_PROXY: 'http://secure.test:3128' };

    expect(proxyFor('http://example.com', env)).toBeUndefined();
    expect(proxyFor('https://example.com', env)).toBe('http://secure.test:3128');
    expect(proxyFor('https://example.com', { ...on, HTTP_PROXY: PROXY })).toBe(PROXY);
  });

  test('uses the http proxy for https when the https variable is empty', () => {
    const env = { ...on, HTTP_PROXY: PROXY };

    expect(proxyFor('https://example.com', { ...env, HTTPS_PROXY: '' })).toBe(PROXY);
    // As in undici, an empty lowercase variable hides the uppercase one
    expect(
      proxyFor('https://example.com', {
        ...env,
        https_proxy: '',
        HTTPS_PROXY: 'http://secure.test:3128',
      })
    ).toBe(PROXY);
  });

  test('prefers the lowercase variables', () => {
    expect(
      proxyFor('http://example.com', { ...on, http_proxy: PROXY, HTTP_PROXY: 'http://other.test' })
    ).toBe(PROXY);
  });

  test.each([
    ['localhost', 'http://localhost:1337', undefined],
    ['example.com', 'http://api.example.com', undefined],
    ['.example.com', 'http://example.com', undefined],
    ['*.example.com', 'http://example.com', PROXY],
    ['*.example.com', 'http://api.example.com', undefined],
    ['example.com:8080', 'http://example.com', PROXY],
    ['example.com:8080', 'http://example.com:8080', undefined],
    ['*', 'http://anything.test', undefined],
    ['[::1]:80', 'http://[::1]', undefined],
    ['::1', 'http://[::1]:1337', undefined],
    ['other.test', 'http://example.com', PROXY],
    ['other.test, LOCALHOST', 'http://localhost.', undefined],
  ])('applies NO_PROXY=%s to %s', (noProxy, url, expected) => {
    expect(proxyFor(url, { ...on, HTTP_PROXY: PROXY, NO_PROXY: noProxy })).toBe(expected);
  });
});
