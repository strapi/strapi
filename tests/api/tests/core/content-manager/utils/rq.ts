import type { Client, Method, Response } from '../../../helpers';

/**
 * The request helper of the old content-manager tests (`createAgent` of the
 * old api-tests package): `rq({ method, url, body, qs })`, `rq.get(url, { qs })`… and
 * `setURLPrefix`. Responses keep supertest's `statusCode` and lower-case `headers` object, so the
 * migrated files keep their request calls and assertions as they were.
 */

export interface RqOptions {
  url: string;
  method?: Method;
  body?: unknown;
  qs?: Record<string, unknown>;
  headers?: Record<string, string>;
  /** Multipart body (uploads), sent instead of `body`. */
  formData?: FormData;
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
  put: Shorthand;
  delete: Shorthand;
  /** Prefix of the urls of the next requests, like the old agent's. */
  setURLPrefix: (prefix: string) => Rq;
};

export const asRq = (client: Client): Rq => {
  let urlPrefix = '';

  const rq = async ({
    url,
    method = 'GET',
    body,
    qs,
    headers,
    formData,
  }: RqOptions): Promise<RqResponse> => {
    const res = await client.request(`${urlPrefix}${url}`, {
      method,
      // The old agent sent the body only when it was truthy, and as JSON unless it was multipart.
      body: body || undefined,
      formData,
      query: qs,
      headers: formData ? headers : { 'content-type': 'application/json', ...headers },
    });

    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((value, name) => {
      responseHeaders[name] = value;
    });

    return {
      status: res.status,
      statusCode: res.status,
      headers: responseHeaders,
      body: res.body,
    };
  };

  const shorthand =
    (method: Method): Shorthand =>
    (url, options = {}) =>
      rq({ ...options, url, method });

  const agent: Rq = Object.assign(rq, {
    get: shorthand('GET'),
    post: shorthand('POST'),
    put: shorthand('PUT'),
    delete: shorthand('DELETE'),
    setURLPrefix(prefix: string) {
      urlPrefix = prefix;
      return agent;
    },
  });

  return agent;
};
