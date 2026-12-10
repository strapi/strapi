import { EventEmitter } from 'node:events';
import https from 'node:https';
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  fetchMetadataDocument,
  METADATA_DOCUMENT_FETCH_TIMEOUT_MS,
  publicOnlyLookup,
} from '../client-metadata-document';

vi.mock('node:https', () => ({ default: { get: vi.fn() } }));

const DOCUMENT_URL = 'https://client.example/oauth/client.json';

/**
 * Stands in for the ClientRequest of https.get: `destroy(error)` emits 'error' then 'close',
 * like the real one.
 */
class FakeRequest extends EventEmitter {
  destroyed = false;

  destroy(error?: Error) {
    if (this.destroyed) {
      return this;
    }

    this.destroyed = true;

    if (error) {
      this.emit('error', error);
    }
    this.emit('close');

    return this;
  }
}

class FakeResponse extends EventEmitter {
  constructor(
    public statusCode: number,
    public headers: Record<string, string> = {}
  ) {
    super();
  }

  resume() {
    return this;
  }
}

describe('fetchMetadataDocument', () => {
  let request: FakeRequest;
  let respond: (response: FakeResponse) => void;

  beforeEach(() => {
    vi.useFakeTimers();

    request = new FakeRequest();
    vi.mocked(https.get).mockImplementation(((...args: unknown[]) => {
      respond = args[2] as (response: FakeResponse) => void;

      return request;
    }) as unknown as typeof https.get);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(https.get).mockReset();
  });

  const start = () => {
    const result = fetchMetadataDocument(DOCUMENT_URL);
    // Observe the outcome right away, so a rejection is never unhandled.
    const settled = result.then(
      (value) => ({ value }),
      (error: Error) => ({ error })
    );

    return { settled };
  };

  test('requests with the public-only lookup and the idle timeout', () => {
    start();

    expect(https.get).toHaveBeenCalledWith(
      DOCUMENT_URL,
      expect.objectContaining({
        lookup: publicOnlyLookup,
        timeout: METADATA_DOCUMENT_FETCH_TIMEOUT_MS,
      }),
      expect.any(Function)
    );
  });

  test('resolves the body and clears the deadline once the request closes', async () => {
    const { settled } = start();
    const response = new FakeResponse(200, { 'cache-control': 'max-age=600' });

    respond(response);
    response.emit('data', Buffer.from('{"client_id":'));
    response.emit('data', Buffer.from('"x"}'));
    response.emit('end');
    request.emit('close');

    await expect(settled).resolves.toEqual({
      value: { body: '{"client_id":"x"}', cacheControl: 'max-age=600' },
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(request.destroyed).toBe(false);
  });

  test('aborts a response that trickles bytes past the deadline', async () => {
    const { settled } = start();
    const response = new FakeResponse(200);

    respond(response);

    // One byte every second: the socket is never idle for long, and the size stays tiny.
    const steps = METADATA_DOCUMENT_FETCH_TIMEOUT_MS / 1000;
    for (let step = 1; step < steps; step += 1) {
      vi.advanceTimersByTime(1000);
      response.emit('data', Buffer.from('a'));
    }

    expect(request.destroyed).toBe(false);

    vi.advanceTimersByTime(1000);

    expect(request.destroyed).toBe(true);
    await expect(settled).resolves.toEqual({ error: new Error('Request timed out') });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('aborts when the host never answers', async () => {
    const { settled } = start();

    vi.advanceTimersByTime(METADATA_DOCUMENT_FETCH_TIMEOUT_MS);

    expect(request.destroyed).toBe(true);
    await expect(settled).resolves.toEqual({ error: new Error('Request timed out') });
  });

  test('rejects a document over the size limit', async () => {
    const result = fetchMetadataDocument(DOCUMENT_URL, { maxBytes: 4 });
    const settled = result.then(
      (value) => ({ value }),
      (error: Error) => ({ error })
    );
    const response = new FakeResponse(200);

    respond(response);
    response.emit('data', Buffer.from('12345'));

    await expect(settled).resolves.toEqual({ error: new Error('Document is too large') });
    expect(vi.getTimerCount()).toBe(0);
  });

  test('rejects a status other than 200', async () => {
    const { settled } = start();

    respond(new FakeResponse(302, { location: 'https://elsewhere.example/' }));

    await expect(settled).resolves.toEqual({ error: new Error('Unexpected status 302') });
  });
});
