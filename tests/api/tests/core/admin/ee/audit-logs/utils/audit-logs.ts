import type { Data, Modules } from '@strapi/types';

import { queryDb, type Server } from '@strapi/tests-shared';

import type { Client, Method, Response } from '../../../../../helpers';

/** The `details` fields the tests read. Each event fills in its own. */
export interface AuditLogDetails {
  url?: string;
  expiresAt?: string;
  permissions?: unknown[];
  changes?: Record<string, unknown>;
  [field: string]: unknown;
}

/** An `admin::audit-log` row, with its user populated. */
export interface AuditLog {
  id: Data.ID;
  action: string;
  date: string;
  payload: Modules.AuditLogs.StoredPayload<AuditLogDetails>;
  user: { id: Data.ID; email: string } | null;
}

/** The rows matching `where`, oldest first. */
export const findAuditLogs = (server: Server, where: Record<string, unknown> = {}) =>
  queryDb<AuditLog[]>(server, 'admin::audit-log', 'findMany', {
    where,
    populate: ['user'],
    orderBy: { id: 'asc' },
  });

export const deleteAuditLogs = async (server: Server) => {
  await queryDb(server, 'admin::audit-log', 'deleteMany');
};

export interface RqResponse {
  statusCode: number;
  body: Response['body'];
  /** The body of a response that isn't JSON (a CSV export). */
  text: string;
  /** By lowercased name. */
  headers: Record<string, string>;
}

export type Rq = (options: {
  url: string;
  method?: Method;
  body?: unknown;
  qs?: Record<string, unknown>;
  formData?: FormData;
}) => Promise<RqResponse>;

/** `rq({ url, method, body, qs })` requests over a client, answered with a `statusCode`. */
export const createRq =
  (client: Client): Rq =>
  async ({ url, method = 'GET', body, qs, formData }) => {
    const res = await client.request(url, { method, body, query: qs, formData });
    const headers: Record<string, string> = {};
    res.headers.forEach((value, name) => {
      headers[name] = value;
    });
    return {
      statusCode: res.status,
      body: res.body,
      text: typeof res.body === 'string' ? res.body : '',
      headers,
    };
  };
