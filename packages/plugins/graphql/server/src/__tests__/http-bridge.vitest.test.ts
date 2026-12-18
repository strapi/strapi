import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';

import {
  buildWebRequest,
  createFetchBridgeHandler,
  type StrapiHttpRouteContext,
} from '../http-bridge';
import type { GraphQLProviderInstance } from '../providers/types';

const createMockCtx = (
  overrides: {
    method?: string;
    url?: string;
    header?: Record<string, string | string[] | undefined>;
    body?: unknown;
    rawBody?: string;
  } = {}
) => {
  const resEmitter = new EventEmitter() as ServerResponse & { writableEnded: boolean };
  resEmitter.writableEnded = false;

  const reqStream = Readable.from(
    overrides.rawBody !== undefined ? [Buffer.from(overrides.rawBody)] : []
  ) as unknown as IncomingMessage;

  const responseHeaders = new Map<string, string | string[]>();
  const ctx: StrapiHttpRouteContext = {
    request: {
      method: overrides.method ?? 'POST',
      url: overrides.url ?? '/graphql',
      header: overrides.header ?? { host: 'localhost:1337', 'content-type': 'application/json' },
      body: overrides.body,
    },
    req: reqStream,
    res: resEmitter,
    state: { auth: { strategy: 'content-api' } },
    status: 0,
    body: undefined,
    set: vi.fn((field: string, val: string | string[]) => {
      responseHeaders.set(field.toLowerCase(), val);
    }),
  };

  return { ctx, resEmitter, responseHeaders };
};

const readStreamBody = async (body: unknown): Promise<string> => {
  if (typeof body === 'string') {
    return body;
  }
  if (body instanceof Readable) {
    const chunks: Buffer[] = [];
    for await (const chunk of body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  return String(body ?? '');
};

describe('http-bridge', () => {
  it('bridges Web Request/Response, streams the response body, and forwards multi-value Set-Cookie headers', async () => {
    const provider: GraphQLProviderInstance = {
      fetch: vi.fn(async (request, gqlCtx) => {
        expect(request.url).toBe('https://example.com/graphql');
        expect(await request.text()).toBe('{"query":"{ hello }"}');
        expect(gqlCtx.state).toEqual({ auth: { strategy: 'content-api' } });
        expect(gqlCtx.request).toBe(request);
        expect(gqlCtx.koaContext).toBeDefined();

        const headers = new Headers({ 'content-type': 'application/json' });
        headers.append('set-cookie', 'a=1; Path=/');
        headers.append('set-cookie', 'b=2; Path=/');
        return new Response(JSON.stringify({ data: { hello: 'world' } }), {
          status: 200,
          headers,
        });
      }),
      isPlaygroundEnabled: () => false,
    };

    const handler = createFetchBridgeHandler(provider);
    const { ctx, responseHeaders } = createMockCtx({
      header: {
        host: 'example.com',
        'x-forwarded-proto': 'https, http',
        'content-type': 'application/json',
      },
      rawBody: '{"query":"{ hello }"}',
    });

    await handler(ctx);

    expect(ctx.status).toBe(200);
    expect(responseHeaders.get('set-cookie')).toEqual(['a=1; Path=/', 'b=2; Path=/']);
    expect(ctx.body).toBeInstanceOf(Readable);
    expect(await readStreamBody(ctx.body)).toBe('{"data":{"hello":"world"}}');
  });

  it('returns 413 when request body exceeds maxBodySize', async () => {
    const provider: GraphQLProviderInstance = {
      fetch: vi.fn(),
      isPlaygroundEnabled: () => false,
    };

    const handler = createFetchBridgeHandler(provider, { maxBodySize: 16 });
    const { ctx } = createMockCtx({
      rawBody: 'a'.repeat(32),
    });

    await handler(ctx);

    expect(ctx.status).toBe(413);
    expect(provider.fetch).not.toHaveBeenCalled();
  });

  it('returns 400 when Host header produces an invalid URL', async () => {
    const provider: GraphQLProviderInstance = {
      fetch: vi.fn(),
      isPlaygroundEnabled: () => false,
    };

    const handler = createFetchBridgeHandler(provider);
    const { ctx } = createMockCtx({
      header: { host: 'invalid host name:::1234' },
      rawBody: '{}',
    });

    await handler(ctx);

    expect(ctx.status).toBe(400);
    expect(provider.fetch).not.toHaveBeenCalled();
  });

  it('aborts context.signal when client disconnects before response ends and cleans up listener', async () => {
    let observedAborted = false;
    const provider: GraphQLProviderInstance = {
      fetch: vi.fn(async (_request, gqlCtx) => {
        resEmitter.emit('close');
        observedAborted = Boolean(gqlCtx.signal?.aborted);
        return new Response(JSON.stringify({ data: null }), { status: 200 });
      }),
      isPlaygroundEnabled: () => false,
    };

    const handler = createFetchBridgeHandler(provider);
    const { ctx, resEmitter } = createMockCtx({ rawBody: '{}' });

    await handler(ctx);

    expect(observedAborted).toBe(true);
    expect(resEmitter.listenerCount('close')).toBe(0);
  });

  it('serializes object bodies and forwards non-cookie response headers', async () => {
    const provider: GraphQLProviderInstance = {
      fetch: vi.fn(async () => {
        return new Response(null, {
          status: 204,
          headers: { 'x-custom': 'ok', 'set-cookie': 'ignored=1' },
        });
      }),
      isPlaygroundEnabled: () => false,
    };

    const handler = createFetchBridgeHandler(provider);
    const { ctx, responseHeaders } = createMockCtx({
      body: { query: '{ hello }' },
    });

    await handler(ctx);

    expect(ctx.status).toBe(204);
    expect(responseHeaders.get('x-custom')).toBe('ok');
    expect(ctx.body).toBeUndefined();
    expect(provider.fetch).toHaveBeenCalled();
  });

  it('swallows AbortError when the provider fetch aborts after client disconnect', async () => {
    let resEmitter: EventEmitter | undefined;
    const provider: GraphQLProviderInstance = {
      fetch: vi.fn(async () => {
        resEmitter?.emit('close');
        const error = new Error('Aborted');
        error.name = 'AbortError';
        throw error;
      }),
      isPlaygroundEnabled: () => false,
    };

    const handler = createFetchBridgeHandler(provider);
    const mock = createMockCtx({ rawBody: '{}' });
    resEmitter = mock.resEmitter;
    await expect(handler(mock.ctx)).resolves.toBeUndefined();
  });

  it('rethrows unexpected provider errors', async () => {
    const provider: GraphQLProviderInstance = {
      fetch: vi.fn(async () => {
        throw new Error('provider exploded');
      }),
      isPlaygroundEnabled: () => false,
    };

    const handler = createFetchBridgeHandler(provider);
    const { ctx } = createMockCtx({ rawBody: '{}' });

    await expect(handler(ctx)).rejects.toThrow('provider exploded');
  });
});

describe('buildWebRequest', () => {
  it('omits a body for GET and respects forwarded protocol defaults', async () => {
    const reqStream = Readable.from([]) as unknown as IncomingMessage;
    const ctx: StrapiHttpRouteContext = {
      request: {
        method: 'GET',
        url: '/graphql',
        header: { host: 'localhost', ':authority': 'ignored' },
      },
      req: reqStream,
      res: {} as ServerResponse,
      state: {},
      status: 0,
      body: undefined,
      set: vi.fn(),
    };

    const request = await buildWebRequest(ctx, new AbortController().signal);

    expect(request.method).toBe('GET');
    expect(request.url).toBe('http://localhost/graphql');
    expect([...request.headers.keys()].some((name) => name.startsWith(':'))).toBe(false);
  });

  it('rejects oversized bodies declared by content-length', async () => {
    const reqStream = Readable.from([]) as unknown as IncomingMessage;
    const ctx: StrapiHttpRouteContext = {
      request: {
        method: 'POST',
        url: '/graphql',
        header: { host: 'localhost', 'content-length': '4096' },
      },
      req: reqStream,
      res: {} as ServerResponse,
      state: {},
      status: 0,
      body: undefined,
      set: vi.fn(),
    };

    await expect(buildWebRequest(ctx, new AbortController().signal, 128)).rejects.toMatchObject({
      name: 'PayloadTooLargeError',
    });
  });

  it('rejects oversized pre-parsed ctx.request.body even without content-length', async () => {
    const reqStream = Readable.from([]) as unknown as IncomingMessage;
    const ctx: StrapiHttpRouteContext = {
      request: {
        method: 'POST',
        url: '/graphql?x=1',
        header: { host: 'localhost', 'content-type': 'application/json' },
        body: { query: 'x'.repeat(256) },
      },
      req: reqStream,
      res: {} as ServerResponse,
      state: {},
      status: 0,
      body: undefined,
      set: vi.fn(),
    };

    await expect(buildWebRequest(ctx, new AbortController().signal, 128)).rejects.toMatchObject({
      name: 'PayloadTooLargeError',
    });
  });

  it('prefers ctx.request.protocol over spoofed x-forwarded-proto', async () => {
    const reqStream = Readable.from([]) as unknown as IncomingMessage;
    const ctx: StrapiHttpRouteContext = {
      request: {
        method: 'GET',
        url: '/graphql',
        protocol: 'http',
        header: { host: 'localhost', 'x-forwarded-proto': 'https' },
      },
      req: reqStream,
      res: {} as ServerResponse,
      state: {},
      status: 0,
      body: undefined,
      set: vi.fn(),
    };

    const request = await buildWebRequest(ctx, new AbortController().signal);
    expect(request.url).toBe('http://localhost/graphql');
  });

  it('destroys streamed response and detaches listeners on client disconnect', async () => {
    const { ctx, resEmitter } = createMockCtx({ method: 'GET', url: '/graphql' });
    let capturedSignal: AbortSignal | undefined;

    const provider: GraphQLProviderInstance = {
      async fetch(_request, context) {
        capturedSignal = context.signal;
        const stream = new ReadableStream({
          start() {
            // Keep stream open until destroyed
          },
        });
        return new Response(stream, { status: 200 });
      },
      isPlaygroundEnabled: () => false,
    };

    const handler = createFetchBridgeHandler(provider);
    await handler(ctx);

    const bodyStream = ctx.body as Readable;
    expect(bodyStream).toBeInstanceOf(Readable);
    expect(resEmitter.listenerCount('close')).toBeGreaterThan(0);

    resEmitter.emit('close');

    expect(capturedSignal?.aborted).toBe(true);
    expect(bodyStream.destroyed).toBe(true);
    expect(resEmitter.listenerCount('close')).toBe(0);
    expect(resEmitter.listenerCount('finish')).toBe(0);
  });

  it('detaches onClose immediately when ctx.res lacks once', async () => {
    const on = vi.fn();
    const off = vi.fn();
    const reqStream = Readable.from([]) as unknown as IncomingMessage;
    const ctx: StrapiHttpRouteContext = {
      request: {
        method: 'GET',
        url: '/graphql',
        header: { host: 'localhost:1337' },
      },
      req: reqStream,
      res: {
        writableEnded: false,
        on,
        off,
      } as unknown as ServerResponse,
      state: {},
      status: 0,
      body: undefined,
      set: vi.fn(),
    };

    const provider: GraphQLProviderInstance = {
      async fetch() {
        return new Response('ok', { status: 200 });
      },
      isPlaygroundEnabled: () => false,
    };

    const handler = createFetchBridgeHandler(provider);
    await handler(ctx);

    expect(on).toHaveBeenCalledWith('close', expect.any(Function));
    expect(off).toHaveBeenCalledWith('close', on.mock.calls[0][1]);
  });
});
