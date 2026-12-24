import { beforeEach, describe, expect, it, vi } from 'vitest';
import { errors } from '@strapi/utils';
import type { Core, Struct } from '@strapi/types';
import type Koa from 'koa';

import { createWriteGuard, localeOf } from '../write-guard';

const ARTICLE = 'api::article.article';
const HOME = 'api::home.home';

const schemaOf = (uid: string, kind: string, name: string) =>
  ({
    uid,
    modelType: 'contentType',
    kind,
    info: { singularName: name, pluralName: `${name}s`, displayName: name },
    options: { draftAndPublish: true },
    attributes: { title: { type: 'string' } },
  }) as unknown as Struct.CollectionTypeSchema;

const article = schemaOf(ARTICLE, 'collectionType', 'article');
const home = schemaOf(HOME, 'singleType', 'home');

const auth = { strategy: { name: 'end-users' }, credentials: { id: 1 } };

type Mock = ReturnType<typeof vi.fn>;

const ctxOf = (query: Record<string, unknown> = {}, state: Record<string, unknown> = { auth }) =>
  ({ query, state }) as unknown as Koa.Context;

describe('Core controllers: the write guard', () => {
  let subjectAware: boolean;
  let service: Record<string, Mock>;
  let permissions: { isSubjectAware: Mock; write: Mock };

  beforeEach(() => {
    subjectAware = true;
    service = {
      create: vi.fn(async () => 'created'),
      update: vi.fn(async () => 'updated'),
      createOrUpdate: vi.fn(async () => 'createdOrUpdated'),
      delete: vi.fn(async () => 'deleted'),
      findOne: vi.fn(async () => 'one'),
      find: vi.fn(async () => 'found'),
    };
    permissions = {
      isSubjectAware: vi.fn(() => subjectAware),
      write: vi.fn(async () => 'written'),
    };

    global.strapi = {
      contentAPI: { permissions },
      service: vi.fn(() => service),
    } as unknown as Core.Strapi;
  });

  describe('write', () => {
    it('goes through permissions.write with the request as it came: caller, locale, status and the core service', async () => {
      const prepareQuery = vi.fn();
      const ctx = ctxOf({ locale: ['fr', 'de'], status: 'published' });

      await expect(
        createWriteGuard(article).write(ctx, { action: 'update', documentId: 'a1', prepareQuery })
      ).resolves.toBe('written');

      expect(permissions.write).toHaveBeenCalledWith(auth, ARTICLE, {
        action: 'update',
        documentId: 'a1',
        prepareQuery,
        locale: ['fr', 'de'],
        status: 'published',
        writer: expect.any(Object),
      });
    });

    it("writes with the type's core service, looked up for each call because projects override it", async () => {
      await createWriteGuard(article).write(ctxOf(), { action: 'create', prepareQuery: vi.fn() });

      const { writer } = permissions.write.mock.calls[0][2];

      await writer.create({ a: 1 });
      await writer.update('a1', { b: 2 });
      await writer.delete('a1', { c: 3 });
      await writer.read('a1', { d: 4 });

      expect(service.create).toHaveBeenCalledWith({ a: 1 });
      expect(service.update).toHaveBeenCalledWith('a1', { b: 2 });
      expect(service.delete).toHaveBeenCalledWith('a1', { c: 3 });
      expect(service.findOne).toHaveBeenCalledWith('a1', { d: 4 });
    });

    it('writes a single type with createOrUpdate, delete and find, which take no document id', async () => {
      await createWriteGuard(home).write(ctxOf(), { action: 'update', prepareQuery: vi.fn() });

      const { writer } = permissions.write.mock.calls[0][2];

      await writer.update(undefined, { b: 2 });
      await writer.delete(undefined, { c: 3 });
      await writer.read('h1', { d: 4 });

      expect(service.createOrUpdate).toHaveBeenCalledWith({ b: 2 });
      expect(service.delete).toHaveBeenCalledWith({ c: 3 });
      expect(service.find).toHaveBeenCalledWith({ d: 4 });
      expect(service.update).not.toHaveBeenCalled();
      expect(service.findOne).not.toHaveBeenCalled();
    });
  });

  describe('putStatusInQuery', () => {
    const step = (status: 'draft' | 'published' | undefined, action = 'create') =>
      ({ action, status, creates: false, documentId: undefined }) as never;

    it('puts the resolved status in the query, where the later steps read it', () => {
      const ctx = ctxOf({ status: 'published' });

      createWriteGuard(article).putStatusInQuery(ctx, step('draft'));

      expect(ctx.query.status).toBe('draft');
    });

    it('leaves the query as it came when the status did not change', () => {
      const query = { status: 'draft' };
      const ctx = ctxOf(query);

      createWriteGuard(article).putStatusInQuery(ctx, step('draft'));

      expect(ctx.query).toBe(query);
      expect(query).toEqual({ status: 'draft' });
    });

    it('adds no status to a query that sent none and got none', () => {
      const query = {};

      createWriteGuard(article).putStatusInQuery(ctxOf(query), step(undefined));

      expect(query).toEqual({});
    });

    it('leaves the query of a delete alone', () => {
      const query = { status: 'published' };

      createWriteGuard(article).putStatusInQuery(ctxOf(query), step(undefined, 'delete'));

      expect(query).toEqual({ status: 'published' });
    });
  });

  describe('bodyData', () => {
    it('gives the data of the body, and refuses a body without any', () => {
      const guard = createWriteGuard(article);
      const withBody = (body: unknown) => ({ request: { body } }) as unknown as Koa.Context;

      expect(guard.bodyData(withBody({ data: { title: 't' } }))).toEqual({ title: 't' });

      for (const body of [{}, { data: 'x' }, { data: null }, undefined]) {
        expect(() => guard.bodyData(withBody(body))).toThrow(errors.ValidationError);
      }
    });
  });

  describe('markCreates and markInputAction', () => {
    it('marks the context, creating its state when there is none', () => {
      const ctx = { query: {} } as unknown as Koa.Context;

      createWriteGuard(article).markCreates(ctx);

      expect(ctx.state.createsEntry).toBe(true);
    });

    it('marks the input action for a subject-aware caller', () => {
      const ctx = ctxOf();

      createWriteGuard(article).markInputAction(ctx, 'update');

      expect(ctx.state.inputAction).toBe('update');
    });

    it('leaves the input action of a caller that is not subject-aware unset', () => {
      subjectAware = false;
      const ctx = ctxOf();

      createWriteGuard(article).markInputAction(ctx, 'create');

      expect(ctx.state).not.toHaveProperty('inputAction');
    });
  });

  describe('localeOf', () => {
    it('gives the locale as it came, a list and a wildcard included', () => {
      expect(localeOf(ctxOf({ locale: 'fr' }))).toBe('fr');
      expect(localeOf(ctxOf({ locale: ['fr', 'de'] }))).toEqual(['fr', 'de']);
      expect(localeOf(ctxOf({ locale: '*' }))).toBe('*');
      expect(localeOf(ctxOf({}))).toBeUndefined();
    });
  });
});
