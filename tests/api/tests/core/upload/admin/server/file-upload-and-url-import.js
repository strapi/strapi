'use strict';

/**
 * The URL import fetches with the server's global `fetch` (through `strapi.fetch`): `mockFetch`
 * answers the given URLs in its place, as `withMockedFetch` of the old suite did in the test
 * process. A response is `{ url, status, headers, size }`, with a body of `size` bytes and its
 * Content-Length, or `{ url, status, headers, chunks, chunkSize }`, streamed without one.
 * The hostname is still resolved for real: the import refuses private addresses first.
 */

let originalFetch = null;
let responses = [];

const toResponse = ({ status = 200, headers = {}, size = 0, chunks, chunkSize }) => {
  if (chunks !== undefined) {
    const body = new ReadableStream({
      start(controller) {
        for (let i = 0; i < chunks; i += 1) {
          controller.enqueue(new Uint8Array(chunkSize));
        }
        controller.close();
      },
    });
    return new Response(body, { status, headers });
  }

  const responseHeaders = new Headers(headers);
  if (size && !responseHeaders.has('Content-Length')) {
    responseHeaders.set('Content-Length', String(size));
  }
  return new Response(new Uint8Array(size), { status, headers: responseHeaders });
};

module.exports = {
  actions: {
    setConfig({ strapi }, { path, value }) {
      strapi.config.set(path, value);
    },

    mockFetch(_context, { responses: mocked }) {
      responses = mocked;
      if (originalFetch) {
        return;
      }
      originalFetch = globalThis.fetch;
      globalThis.fetch = async (url, init) => {
        const normalizedUrl = typeof url === 'string' ? url : (url?.url ?? String(url));
        const response = responses.find((candidate) => candidate.url === normalizedUrl);
        return response ? toResponse(response) : originalFetch.call(globalThis, url, init);
      };
    },

    restoreFetch() {
      if (originalFetch) {
        globalThis.fetch = originalFetch;
        originalFetch = null;
      }
      responses = [];
    },
  },
};
