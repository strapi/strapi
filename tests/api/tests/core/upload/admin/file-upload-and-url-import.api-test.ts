import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  runInServer,
  scaffoldServerScript,
  stopAllServers,
  type Server,
} from '@strapi/tests-shared';

import {
  adminLogin,
  createAdminClient,
  request,
  setupApp,
  SUPER_ADMIN,
  type Method,
  type Response,
  type TestApp,
} from '../../../helpers';
import { asRq, fixture, headersToObject, type Rq } from '../utils/upload-files';

interface SSEEvent {
  event: string;
  data: Response['body'];
}

/** A response `fetch` gets in the server instead of fetching the URL (server script). */
interface MockedResponse {
  url: string;
  status?: number;
  headers?: Record<string, string>;
  size?: number;
  chunks?: number;
  chunkSize?: number;
}

let ctx: TestApp;
let rq: Rq;

const setConfig = (configPath: string, value: unknown) =>
  runInServer(ctx.server, 'file-upload-and-url-import', 'setConfig', { path: configPath, value });

const withMockedFetch = async (responses: MockedResponse[], fn: () => Promise<void>) => {
  await runInServer(ctx.server, 'file-upload-and-url-import', 'mockFetch', { responses });
  try {
    await fn();
  } finally {
    await runInServer(ctx.server, 'file-upload-and-url-import', 'restoreFetch');
  }
};

/**
 * Parse SSE events from a response buffer
 */
const parseSSEEvents = (data: string) => {
  const events: SSEEvent[] = [];
  const lines = data.split('\n');

  let currentEvent: string | null = null;
  let currentData: string | null = null;

  for (const line of lines) {
    if (line.startsWith('event: ')) {
      currentEvent = line.slice(7).trim();
    } else if (line.startsWith('data: ')) {
      currentData = line.slice(6).trim();
      if (currentEvent && currentData) {
        try {
          events.push({ event: currentEvent, data: JSON.parse(currentData) });
        } catch {
          events.push({ event: currentEvent, data: currentData });
        }
        currentEvent = null;
        currentData = null;
      }
    }
  }

  return events;
};

/**
 * A request read to its end, for the Server-Sent Events of the URL import
 */
const makeRawRequest = async (
  server: Server,
  options: { method: Method; path: string; headers: Record<string, string>; body?: unknown }
) => {
  const { method, path: urlPath, headers, body } = options;
  const res = await request(server, urlPath, { method, headers, body });
  const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body);

  return {
    statusCode: res.status,
    headers: headersToObject(res.headers),
    body: text,
    events: parseSSEEvents(text),
  };
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-file-upload-and-url-import',
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/file-upload-and-url-import.js'));
    },
  });
  rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
});

afterAll(stopAllServers);

describe('File upload and URL import', () => {
  describe('POST /upload/files - Single file upload', () => {
    describe('Authentication', () => {
      test('Rejects unauthenticated requests', async () => {
        const res = await makeRawRequest(ctx.server, {
          method: 'POST',
          path: '/upload/files',
          headers: {},
        });

        expect(res.statusCode).toBe(401);
      });
    });

    describe('Validation', () => {
      test('Rejects when no files are provided', async () => {
        const res = await rq({
          method: 'POST',
          url: '/upload/files',
          formData: {},
        });

        expect(res.statusCode).toBe(400);
      });
    });

    describe('Upload', () => {
      test('Uploads a single file and returns the created File', async () => {
        const res = await rq({
          method: 'POST',
          url: '/upload/files',
          formData: {
            files: fixture('rec.jpg'),
          },
        });

        expect(res.statusCode).toBe(201);
        // The endpoint returns the created File object directly (not an array).
        expect(res.body).toHaveProperty('id');
        expect(res.body).toHaveProperty('url');
        expect(res.body.mime).toMatch(/^image\//);
      });

      test('Applies fileInfo metadata to the uploaded file', async () => {
        const fileInfo = {
          name: 'custom-name',
          caption: 'Test caption',
          alternativeText: 'Test alt text',
        };

        const res = await rq({
          method: 'POST',
          url: '/upload/files',
          formData: {
            files: fixture('rec.jpg'),
            fileInfo: JSON.stringify(fileInfo),
          },
        });

        expect(res.statusCode).toBe(201);
        expect(res.body.caption).toBe('Test caption');
        expect(res.body.alternativeText).toBe('Test alt text');
      });
    });

    describe('File restriction', () => {
      afterEach(async () => {
        // Reset config after each test
        await setConfig('plugin::upload.security', {});
      });

      test('Returns a validation error when MIME type is denied', async () => {
        await setConfig('plugin::upload.security', { deniedTypes: ['image/*'] });

        const res = await rq({
          method: 'POST',
          url: '/upload/files',
          formData: {
            files: fixture('rec.jpg'),
          },
        });

        expect(res.statusCode).toBe(400);
      });
    });
  });

  describe('POST /upload/actions/upload-from-urls - URL import', () => {
    describe('Authentication', () => {
      test('Rejects unauthenticated requests', async () => {
        const res = await makeRawRequest(ctx.server, {
          method: 'POST',
          path: '/upload/actions/upload-from-urls',
          headers: {},
          body: { urls: ['https://example.com/image.jpg'] },
        });

        expect(res.statusCode).toBe(401);
      });
    });

    describe('Validation', () => {
      test('Rejects when no URLs are provided', async () => {
        const res = await rq({
          method: 'POST',
          url: '/upload/actions/upload-from-urls',
          body: {},
        });

        expect(res.statusCode).toBe(400);
      });

      test('Rejects when URLs is empty array', async () => {
        const res = await rq({
          method: 'POST',
          url: '/upload/actions/upload-from-urls',
          body: { urls: [] },
        });

        expect(res.statusCode).toBe(400);
      });

      test('Rejects when URLs is not an array', async () => {
        const res = await rq({
          method: 'POST',
          url: '/upload/actions/upload-from-urls',
          body: { urls: 'https://example.com/image.jpg' },
        });

        expect(res.statusCode).toBe(400);
      });

      test('Rejects when more than 20 URLs are provided', async () => {
        const urls = Array.from({ length: 21 }, (_, i) => `https://example.com/image${i}.jpg`);

        const res = await rq({
          method: 'POST',
          url: '/upload/actions/upload-from-urls',
          body: { urls },
        });

        expect(res.statusCode).toBe(400);
      });
    });

    describe('SSE Events', () => {
      let authToken: string;

      beforeAll(async () => {
        authToken = await adminLogin(ctx.server, SUPER_ADMIN.email, SUPER_ADMIN.password);
      });

      test('Streams file:fetching event when starting URL fetch', async () => {
        const url = 'https://example.com/nonexistent-image.jpg';
        await withMockedFetch([{ url, status: 404 }], async () => {
          const res = await makeRawRequest(ctx.server, {
            method: 'POST',
            path: '/upload/actions/upload-from-urls',
            headers: {
              Authorization: `Bearer ${authToken}`,
              'Content-Type': 'application/json',
            },
            body: { urls: [url] },
          });

          expect(res.statusCode).toBe(200);
          expect(res.headers['content-type']).toBe('text/event-stream');

          const fetchingEvent = res.events.find((e) => e.event === 'file:fetching');
          expect(fetchingEvent).toBeDefined();
          expect(fetchingEvent?.data).toMatchObject({
            url,
            index: 0,
            total: 1,
          });

          const completeEvent = res.events.find((e) => e.event === 'stream:complete');
          expect(completeEvent).toBeDefined();
        });
      });

      test('Streams file:error event for invalid URL protocol', async () => {
        const res = await makeRawRequest(ctx.server, {
          method: 'POST',
          path: '/upload/actions/upload-from-urls',
          headers: {
            Authorization: `Bearer ${authToken}`,
            'Content-Type': 'application/json',
          },
          body: { urls: ['ftp://example.com/file.jpg'] },
        });

        expect(res.statusCode).toBe(200);

        // Should have file:error event for invalid protocol
        const errorEvent = res.events.find((e) => e.event === 'file:error');
        expect(errorEvent).toBeDefined();
        expect(errorEvent?.data.message).toMatch(/Invalid URL|protocol/i);
      });

      test('Handles multiple URLs with file:fetching events for each', async () => {
        const urls = [
          'https://example.com/image1.jpg',
          'https://example.com/image2.jpg',
          'https://example.com/image3.jpg',
        ];

        await withMockedFetch(
          urls.map((url) => ({ url, status: 404 })),
          async () => {
            const res = await makeRawRequest(ctx.server, {
              method: 'POST',
              path: '/upload/actions/upload-from-urls',
              headers: {
                Authorization: `Bearer ${authToken}`,
                'Content-Type': 'application/json',
              },
              body: { urls },
            });

            expect(res.statusCode).toBe(200);

            const fetchingEvents = res.events.filter((e) => e.event === 'file:fetching');
            expect(fetchingEvents.length).toBe(3);

            for (let i = 0; i < 3; i += 1) {
              expect(fetchingEvents[i].data.index).toBe(i);
              expect(fetchingEvents[i].data.total).toBe(3);
              expect(fetchingEvents[i].data.url).toBe(urls[i]);
            }
          }
        );
      });
    });

    describe('Error handling', () => {
      let authToken: string;

      beforeAll(async () => {
        authToken = await adminLogin(ctx.server, SUPER_ADMIN.email, SUPER_ADMIN.password);
      });

      test('Reports errors in stream:complete for failed URLs', async () => {
        const url = 'https://example.com/definitely-does-not-exist-12345.jpg';
        await withMockedFetch([{ url, status: 404 }], async () => {
          const res = await makeRawRequest(ctx.server, {
            method: 'POST',
            path: '/upload/actions/upload-from-urls',
            headers: {
              Authorization: `Bearer ${authToken}`,
              'Content-Type': 'application/json',
            },
            body: { urls: [url] },
          });

          expect(res.statusCode).toBe(200);

          const completeEvent = res.events.find((e) => e.event === 'stream:complete');
          expect(completeEvent).toBeDefined();
          expect(completeEvent?.data.errors.length).toBeGreaterThan(0);
        });
      });

      test('Continues processing remaining URLs after one fails', async () => {
        const urls = [
          'ftp://invalid-protocol.com/file.jpg', // Will fail - invalid protocol
          'https://example.com/another-image.jpg', // Will be attempted
        ];

        await withMockedFetch([{ url: urls[1], status: 404 }], async () => {
          const res = await makeRawRequest(ctx.server, {
            method: 'POST',
            path: '/upload/actions/upload-from-urls',
            headers: {
              Authorization: `Bearer ${authToken}`,
              'Content-Type': 'application/json',
            },
            body: { urls },
          });

          expect(res.statusCode).toBe(200);

          const fetchingEvents = res.events.filter((e) => e.event === 'file:fetching');
          expect(fetchingEvents.length).toBe(2);
        });
      });
    });

    describe('Size limit', () => {
      let authToken: string;

      beforeAll(async () => {
        authToken = await adminLogin(ctx.server, SUPER_ADMIN.email, SUPER_ADMIN.password);
      });

      afterEach(async () => {
        // Reset config after each test
        await setConfig('plugin::upload.sizeLimit', 1000000000); // Reset to default 1GB
      });

      test('Rejects files exceeding sizeLimit based on Content-Length header', async () => {
        // Set a very small size limit (100 bytes)
        await setConfig('plugin::upload.sizeLimit', 100);

        // Use a URL that resolves to a public IP (example.com) so SSRF check passes.
        // Mock fetch so we don't rely on remote servers; mock returns 200 + Content-Length: 1000
        // so the upload service rejects based on size limit.
        const sizeLimitTestUrl = 'https://example.com/bytes/1000';
        await withMockedFetch(
          [
            {
              url: sizeLimitTestUrl,
              status: 200,
              headers: { 'Content-Length': '1000' },
              size: 1000,
            },
          ],
          async () => {
            const res = await makeRawRequest(ctx.server, {
              method: 'POST',
              path: '/upload/actions/upload-from-urls',
              headers: {
                Authorization: `Bearer ${authToken}`,
                'Content-Type': 'application/json',
              },
              body: { urls: [sizeLimitTestUrl] }, // 1000 bytes > 100 byte limit
            });

            expect(res.statusCode).toBe(200);

            const errorEvent = res.events.find((e) => e.event === 'file:error');
            expect(errorEvent).toBeDefined();
            expect(errorEvent?.data.message).toMatch(/too large|size/i);
          }
        );
      });

      test('Rejects files exceeding sizeLimit when no Content-Length header is sent', async () => {
        // Set a very small size limit (100 bytes)
        await setConfig('plugin::upload.sizeLimit', 100);

        // Streamed body of 1000 bytes with no Content-Length header: the limit can only be
        // enforced on the bytes actually received.
        const streamedUrl = 'https://example.com/streamed/no-content-length.bin';
        await withMockedFetch(
          [
            {
              url: streamedUrl,
              status: 200,
              headers: { 'Content-Type': 'application/octet-stream' },
              chunks: 10,
              chunkSize: 100,
            },
          ],
          async () => {
            const res = await makeRawRequest(ctx.server, {
              method: 'POST',
              path: '/upload/actions/upload-from-urls',
              headers: {
                Authorization: `Bearer ${authToken}`,
                'Content-Type': 'application/json',
              },
              body: { urls: [streamedUrl] },
            });

            expect(res.statusCode).toBe(200);

            const errorEvent = res.events.find((e) => e.event === 'file:error');
            expect(errorEvent).toBeDefined();
            // The fetch stage must be the one rejecting it (while streaming), not the downstream
            // checkFileSize validation, which reports "<name> exceeds size limit of ...".
            expect(errorEvent?.data.message).toMatch(/^File too large: maximum allowed size is/);

            // No file was created
            expect(res.events.find((e) => e.event === 'file:complete')).toBeUndefined();
          }
        );
      });
    });
  });

  describe('PUT /upload/files/:id - Update file info', () => {
    let fileId: Data.ID;

    beforeAll(async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload/files',
        formData: {
          files: fixture('rec.jpg'),
        },
      });
      expect(res.statusCode).toBe(201);
      fileId = res.body.id;
    });

    test('Updates the editable metadata of a file', async () => {
      const res = await rq({
        method: 'PUT',
        url: `/upload/files/${fileId}`,
        formData: {
          fileInfo: JSON.stringify({
            name: 'renamed',
            caption: 'Updated caption',
            alternativeText: 'Updated alt text',
          }),
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.id).toBe(fileId);
      expect(res.body.caption).toBe('Updated caption');
      expect(res.body.alternativeText).toBe('Updated alt text');
    });

    test('Returns 404 for an unknown file id', async () => {
      const res = await rq({
        method: 'PUT',
        url: '/upload/files/999999',
        formData: {
          fileInfo: JSON.stringify({ caption: 'nope' }),
        },
      });

      expect(res.statusCode).toBe(404);
    });
  });

  describe('POST /upload/files/:id/replace - Replace file', () => {
    let fileId: Data.ID;

    beforeAll(async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload/files',
        formData: {
          files: fixture('rec.jpg'),
        },
      });
      expect(res.statusCode).toBe(201);
      fileId = res.body.id;
    });

    test('Replaces the binary content of a file, keeping its id', async () => {
      const res = await rq({
        method: 'POST',
        url: `/upload/files/${fileId}/replace`,
        formData: {
          files: fixture('strapi.jpg'),
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.id).toBe(fileId);
      expect(res.body.name).toBe('strapi.jpg');
    });

    test('Rejects replacing with multiple files', async () => {
      const res = await rq({
        method: 'POST',
        url: `/upload/files/${fileId}/replace`,
        formData: {
          files: [fixture('rec.jpg'), fixture('strapi.jpg')],
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toBe('Cannot replace a file with multiple ones');
    });

    test('Returns 404 for an unknown file id', async () => {
      const res = await rq({
        method: 'POST',
        url: '/upload/files/999999/replace',
        formData: {
          files: fixture('rec.jpg'),
        },
      });

      expect(res.statusCode).toBe(404);
    });
  });
});
