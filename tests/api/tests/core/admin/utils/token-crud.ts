import { expect } from 'vitest';

import type { Client, Method, Response } from '../../../helpers';

/** A request as `{ url, method, body }`, answered with the response and its `statusCode`. */
export type Rq = (options: {
  url: string;
  method?: Method;
  body?: unknown;
}) => Promise<Response & { statusCode: number }>;

export const asRq =
  (client: Client): Rq =>
  async ({ url, method = 'GET', body }) => {
    const res = await client.request(url, { method, body });
    return { ...res, statusCode: res.status };
  };

const ISO_DATE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z/;

/** An ISO date string that `Date` gives back unchanged. */
export const isoDate = () =>
  expect.toSatisfy(
    (value: unknown) =>
      typeof value === 'string' &&
      ISO_DATE.test(value) &&
      !Number.isNaN(Date.parse(value)) &&
      new Date(value).toISOString() === value,
    'an ISO date string'
  );

export const omit = (object: Record<string, unknown>, keys: string[]) => {
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(object)) {
    if (!keys.includes(key)) rest[key] = value;
  }
  return rest;
};
