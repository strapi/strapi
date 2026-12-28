import fs from 'node:fs';
import path from 'node:path';

import type { Client, Method, Response } from '../../../helpers';

/**
 * The request helper of the old upload tests: `rq({ method, url, body, qs, formData })` in,
 * `{ status, statusCode, headers, body }` out, so the migrated files keep their request calls.
 */

export const FIXTURES_DIR = path.join(__dirname, '../fixtures');

// The type superagent's form-data gave a file part that had none, from the file's extension.
const MIME_TYPES: Record<string, string> = {
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.tiff': 'image/tiff',
  '.txt': 'text/plain',
  '.webp': 'image/webp',
};

/** A file part of a multipart body. `filename` defaults to the file's name. */
export interface FormFile {
  path: string;
  filename?: string;
  contentType?: string;
}

type FormItem = string | number | FormFile;

/** One field per key, one part per item of an array. */
export type FormValue = FormItem | FormItem[];

/** A file of `tests/core/upload/fixtures`, sent under its own name. */
export const fixture = (name: string): FormFile => ({ path: path.join(FIXTURES_DIR, name) });

/** The old `formData` option: plain fields, files, and arrays of files under one field. */
export const toFormData = (fields: Record<string, FormValue>) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === 'object') {
        const type =
          item.contentType || MIME_TYPES[path.extname(item.path)] || 'application/octet-stream';
        form.append(
          name,
          new Blob([fs.readFileSync(item.path)], { type }),
          item.filename ?? path.basename(item.path)
        );
      } else {
        form.append(name, String(item));
      }
    }
  }
  return form;
};

export interface RqOptions {
  url: string;
  method?: Method;
  body?: unknown;
  qs?: Record<string, unknown>;
  formData?: Record<string, FormValue>;
}

export interface RqResponse {
  status: number;
  statusCode: number;
  headers: Record<string, string>;
  body: Response['body'];
}

type Shorthand = (url: string, options?: Omit<RqOptions, 'url' | 'method'>) => Promise<RqResponse>;

export type Rq = ((options: RqOptions) => Promise<RqResponse>) & {
  get: Shorthand;
  post: Shorthand;
};

/** Response headers as supertest gave them: an object with lower-case names. */
export const headersToObject = (headers: Headers) => {
  const result: Record<string, string> = {};
  headers.forEach((value, name) => {
    result[name] = value;
  });
  return result;
};

export const asRq = (client: Client): Rq => {
  const rq = async ({ url, method = 'GET', body, qs, formData }: RqOptions) => {
    const res = await client.request(url, {
      method,
      // The old agent sent a string body as is, as JSON.
      body: typeof body === 'string' ? JSON.parse(body) : body,
      query: qs,
      formData: formData && toFormData(formData),
    });
    return {
      status: res.status,
      statusCode: res.status,
      headers: headersToObject(res.headers),
      body: res.body,
    };
  };

  return Object.assign(rq, {
    get: (url: string, options: Omit<RqOptions, 'url' | 'method'> = {}) =>
      rq({ ...options, url, method: 'GET' }),
    post: (url: string, options: Omit<RqOptions, 'url' | 'method'> = {}) =>
      rq({ ...options, url, method: 'POST' }),
  });
};
