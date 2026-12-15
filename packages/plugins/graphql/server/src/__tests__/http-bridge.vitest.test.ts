import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';

import { createFetchBridgeHandler, type StrapiHttpRouteContext } from '../http-bridge';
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
        expect(gqlCtx.http).toBe(request);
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
});
