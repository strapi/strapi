import type { Core, Modules } from '@strapi/types';
// Import undici's dispatchers from their own files: loading undici's main entry replaces the
// dispatcher of Node's built-in fetch, which then rejects requests that set their own
// Content-Length on Node 22/24 (https://github.com/nodejs/undici/issues/5500)
/* eslint-disable import/extensions -- required by the ESM build: undici has no exports map */
import ProxyAgent from 'undici/lib/dispatcher/proxy-agent.js';
import Dispatcher1Wrapper from 'undici/lib/dispatcher/dispatcher1-wrapper.js';
import Dispatcher from 'undici/lib/dispatcher/dispatcher.js';
import connect from 'undici/lib/api/api-connect.js';
/* eslint-enable import/extensions */

// undici's main entry adds connect() to every dispatcher. ProxyAgent needs it to open the CONNECT
// tunnel used for https targets, so add it here since the main entry is skipped.
Dispatcher.prototype.connect ??= connect;

// TODO: once core Node exposes a stable way to create a ProxyAgent we will use that instead of undici

interface StrapiFetchOptions {
  logs?: boolean;
}

const isStream = (body: RequestInit['body']) =>
  body instanceof ReadableStream ||
  (typeof body === 'object' && body !== null && Symbol.asyncIterator in body);

// Node's built-in fetch adds its own Content-Length, and undici 8 dispatchers reject the duplicated
// header (https://github.com/nodejs/undici/issues/5500), so drop the caller's one when proxying.
// A stream body has no length of its own and keeps the header, otherwise it would be sent chunked.
// TODO: remove once https://github.com/nodejs/undici/pull/5502 is released and installed
const withoutContentLength = (
  input: Parameters<Fetch>[0],
  init?: RequestInit
): RequestInit | undefined => {
  if (isStream(init?.body)) {
    return init;
  }

  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined)
  );

  if (!headers.has('content-length')) {
    return init;
  }

  headers.delete('content-length');

  return { ...init, headers };
};

/**
 * The options for a request that must go through `dispatcher`, an undici 8 dispatcher, whatever
 * dispatcher `init` names, and without the caller's Content-Length (see withoutContentLength).
 */
export const withDispatcher = (
  input: Parameters<Fetch>[0],
  init: RequestInit | undefined,
  dispatcher: unknown
): RequestInit =>
  // Cast: the global RequestInit types its dispatcher with Node's bundled undici types, which
  // differ from the installed undici version; Dispatcher1Wrapper makes them compatible at runtime
  ({ ...withoutContentLength(input, init), dispatcher }) as RequestInit;

/**
 * A dispatcher for Node's built-in fetch that sends requests through a proxy. Node's built-in
 * fetch runs its own bundled undici, which may still use the legacy (v1) dispatcher handler API
 * that undici 8 removed. Dispatcher1Wrapper bridges both APIs.
 */
export const createProxyDispatcher = (proxy: ConstructorParameters<typeof ProxyAgent>[0]) =>
  new Dispatcher1Wrapper(new ProxyAgent(proxy));

// Create a wrapper for Node's Fetch API that applies a global proxy
export const createStrapiFetch = (strapi: Core.Strapi, options?: StrapiFetchOptions): Fetch => {
  const { logs = true } = options ?? {};

  const strapiFetch: Fetch = (url, options) => {
    const { dispatcher } = strapiFetch;

    // Cast: the global RequestInit types its dispatcher with Node's bundled undici types, which
    // differ from the installed undici version; Dispatcher1Wrapper makes them compatible at runtime
    const fetchOptions = (
      dispatcher ? { dispatcher, ...withoutContentLength(url, options) } : options
    ) as RequestInit | undefined;

    if (logs) {
      strapi.log.debug(`Making request for ${url}`);
    }

    return fetch(url, fetchOptions);
  };

  const proxy =
    strapi.config.get<ConstructorParameters<typeof ProxyAgent>[0]>('server.proxy.fetch') ||
    strapi.config.get<string>('server.proxy.global');

  if (proxy) {
    if (logs) {
      strapi.log.info(`Using proxy for Fetch requests: ${proxy}`);
    }
    strapiFetch.dispatcher = createProxyDispatcher(proxy);
  }

  return strapiFetch;
};

export type Fetch = Modules.Fetch.Fetch;
