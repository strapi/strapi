import { documents, queryDb, type Server } from '@strapi/tests-shared';

/**
 * The Document Service and the query engine of the app in the server, with the call shape the old
 * suite had (`strapi.documents(uid).create(params)`, `strapi.db.query(uid).count(params)`), so a
 * long file keeps its data calls as they were. Each call is `documents()` or `queryDb()` of
 * `@strapi/tests-shared`: dates come back as strings, and what the call needs to send is JSON.
 */

type Call = (params?: Record<string, any>) => Promise<any>;
type CallMany = (params?: Record<string, any>) => Promise<any[]>;

const DOCUMENT_METHODS = [
  'findOne',
  'findFirst',
  'findMany',
  'count',
  'create',
  'update',
  'delete',
  'publish',
  'unpublish',
  'discardDraft',
  'clone',
] as const;

const QUERY_METHODS = [
  'findOne',
  'findMany',
  'count',
  'create',
  'createMany',
  'update',
  'updateMany',
  'delete',
  'deleteMany',
] as const;

export type DocumentsOf = Record<Exclude<(typeof DOCUMENT_METHODS)[number], 'findMany'>, Call> & {
  findMany: CallMany;
};
export type QueryOf = Record<Exclude<(typeof QUERY_METHODS)[number], 'findMany'>, Call> & {
  findMany: CallMany;
};

export const dataOf = (getServer: Server | (() => Server)) => {
  const server = () => (typeof getServer === 'function' ? getServer() : getServer);

  return {
    documents: (uid: string): DocumentsOf =>
      Object.fromEntries(
        DOCUMENT_METHODS.map((method) => [
          method,
          (params: Record<string, any> = {}) => documents(server(), uid as never, method, params),
        ])
      ) as unknown as DocumentsOf,

    db: {
      query: (uid: string): QueryOf =>
        Object.fromEntries(
          QUERY_METHODS.map((method) => [
            method,
            (params: Record<string, any> = {}) => queryDb(server(), uid as never, method, params),
          ])
        ) as unknown as QueryOf,
    },
  };
};

export type DataOf = ReturnType<typeof dataOf>;
