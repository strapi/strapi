import { createRequire } from 'node:module';
import { Writable } from 'node:stream';
import { describe, test, expect, vi } from 'vitest';
import request from 'supertest';
import type { Core } from '@strapi/types';

import createKoaApp from '../../services/server/koa';
import { body, DEFAULT_MAX_FILE_SIZE } from '../body';
import { getMultipartFileName } from '../../utils/multipart-filename';

const strapi = { plugin: () => undefined } as unknown as Core.Strapi;

const createApp = (config: Parameters<typeof body>[0] = {}) => {
  const app = createKoaApp({ proxy: false, proxyIpHeader: '', maxIpsCount: 0, keys: [] });

  app.use(body(config, { strapi }));
  app.use(async (ctx) => {
    const files = ctx.request.files ?? {};

    ctx.body = {
      files: Object.keys(files),
      fileNames: [files.files ?? []].flat().map((file) => file.originalFilename),
      fields: ctx.request.body,
    };
  });

  return app;
};

describe('Body middleware', () => {
  test('answers a file above formidable.maxFileSize with the limit in the error details', async () => {
    const app = createApp({ formidable: { maxFileSize: 10 } });

    const res = await request(app.callback())
      .post('/upload')
      .attach('files', Buffer.alloc(100, 1), 'big.png');

    expect(res.status).toBe(413);
    expect(res.body).toEqual({
      data: null,
      error: {
        status: 413,
        name: 'PayloadTooLargeError',
        message: 'FileTooBig',
        details: { code: 'FileTooBig', limit: 10 },
      },
    });
  });

  test('reports a string maxFileSize as a number', async () => {
    const app = createApp({ formidable: { maxFileSize: '10' as unknown as number } });

    const res = await request(app.callback())
      .post('/upload')
      .attach('files', Buffer.alloc(100, 1), 'big.png');

    expect(res.status).toBe(413);
    expect(res.body.error.details).toEqual({ code: 'FileTooBig', limit: 10 });
  });

  test('matches the maxFileSize default of the formidable that koa-body runs', () => {
    const requireFromKoaBody = createRequire(require.resolve('koa-body'));
    const formidable = requireFromKoaBody('formidable');

    expect(DEFAULT_MAX_FILE_SIZE).toBe(formidable.defaultOptions.maxFileSize);
  });

  test('passes through a file within the limit', async () => {
    const app = createApp({ formidable: { maxFileSize: 1000 } });

    const res = await request(app.callback())
      .post('/upload')
      .attach('files', Buffer.alloc(100, 1), 'small.png');

    expect(res.status).toBe(200);
    expect(res.body.files).toEqual(['files']);
  });

  test('keeps the files of a field in the order they were sent', async () => {
    // The first file sent finishes writing last
    const writeDelays = [60, 30, 0];
    const app = createApp({
      formidable: {
        fileWriteStreamHandler() {
          const delay = writeDelays.shift() ?? 0;

          return new Writable({
            write(_chunk, _encoding, callback) {
              callback();
            },
            final(callback) {
              setTimeout(callback, delay);
            },
          });
        },
      },
    });

    const res = await request(app.callback())
      .post('/upload')
      .attach('files', Buffer.from('a'), 'first.txt')
      .attach('files', Buffer.from('b'), 'second.txt')
      .attach('files', Buffer.from('c'), 'third.txt');

    expect(res.status).toBe(200);
    expect(res.body.fileNames).toEqual(['first.txt', 'second.txt', 'third.txt']);
  });

  test('still calls a configured formidable.onFileBegin with the form as this', async () => {
    const receivers: unknown[] = [];
    const onFileBegin = vi.fn(function handler(this: unknown) {
      receivers.push(this);
    });
    const app = createApp({ formidable: { onFileBegin } });

    const res = await request(app.callback())
      .post('/upload')
      .attach('files', Buffer.alloc(10, 1), 'small.png');

    expect(res.status).toBe(200);
    expect(onFileBegin).toHaveBeenCalledWith(
      'files',
      expect.objectContaining({ originalFilename: 'small.png' })
    );
    expect(receivers).toHaveLength(1);
    expect(receivers[0]).toHaveProperty('parse', expect.any(Function));
    expect(receivers[0]).toHaveProperty('openedFiles');
  });

  test('reads filenames with the linear parser in the formidable that koa-body runs', () => {
    createApp();

    const requireFromKoaBody = createRequire(require.resolve('koa-body'));
    const formidable = requireFromKoaBody('formidable');

    expect(formidable.IncomingForm.prototype._getFileName).toBe(getMultipartFileName);
  });

  test('reads the filename of a part with a long Content-Disposition header quickly', async () => {
    const app = createApp();
    const boundary = 'strapi-boundary';
    const disposition = `form-data; name="files"; ${'filename="report.pdf '.repeat(16000)}`;
    const payload = [
      `--${boundary}`,
      `Content-Disposition: ${disposition}`,
      'Content-Type: text/plain',
      '',
      'a',
      `--${boundary}--`,
      '',
    ].join('\r\n');

    const start = performance.now();
    const res = await request(app.callback())
      .post('/upload')
      .set('Content-Type', `multipart/form-data; boundary=${boundary}`)
      .send(payload);
    const elapsed = performance.now() - start;

    // about 2 s with a filename reader that is quadratic in the header length, under 50 ms without
    expect(res.status).toBe(200);
    expect(elapsed).toBeLessThan(1000);
  });

  test('passes through a multipart request without files', async () => {
    const app = createApp({ formidable: { maxFileSize: 10 } });

    const res = await request(app.callback()).post('/form').field('title', 'hello');

    expect(res.status).toBe(200);
    expect(res.body.fields).toEqual({ title: 'hello' });
  });
});
