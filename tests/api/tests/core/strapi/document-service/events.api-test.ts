// The Document Service events are what this file tests: writes and listeners run in the server.
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { documents, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import type { Fixture } from '../utils/fixtures';
import resources from './resources/index';
import { ARTICLE_UID, setupDocumentServiceApp, type DocumentServiceApp } from './utils';

/** The payload of an event hub event, as JSON. */
type EventPayload = { model: string; uid: string; entry: Fixture };

// Data to create a new article
const articleData = {
  title: 'Article',
  password: 'password',
  private: 'private',
  categories: ['Cat1'],
};

/**
 * Payload of a populated article in an eventHub event.
 * It should not include private or password fields.
 */
const eventPayload = {
  model: 'article',
  uid: ARTICLE_UID,
  entry: {
    title: 'Article',
    categories: [{ documentId: 'Cat1', name: 'Cat1-EN' }],
  },
};

const omit = (entry: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(Object.entries(entry).filter(([key]) => !keys.includes(key)));

let ctx: DocumentServiceApp;

/** Listens to `eventName` in the server from now on: the returned function reads its payloads. */
const listen = async (eventName: string) => {
  const listener = await runInServer<number>(ctx.server, 'events', 'listen', { eventName });

  return () => runInServer<EventPayload[]>(ctx.server, 'events', 'payloads', { listener });
};

beforeAll(async () => {
  ctx = await setupDocumentServiceApp({
    name: 'document-service-events',
    resources,
    scaffold(app) {
      scaffoldServerScript(app, path.join(__dirname, 'server/events.js'));
    },
  });
});

afterAll(stopAllServers);

describe('Document Service Events', () => {
  /**
   * Listens to `eventName`: the returned function resolves with the payload of the next
   * `eventName` event that passes the filter.
   *
   * The events are emitted after the transaction commits.
   */
  const nextEvent = async (
    eventName: string,
    filter: (payload: EventPayload) => boolean = () => true
  ) => {
    const payloads = await listen(eventName);

    return () =>
      vi.waitFor(
        async () => {
          const payload = (await payloads()).find(filter);
          if (payload === undefined) {
            throw new Error(`No ${eventName} event yet`);
          }
          return payload;
        },
        { timeout: 10_000 }
      );
  };

  afterEach(async () => {
    await runInServer(ctx.server, 'events', 'removeAllListeners');
  });

  describe('Creates', () => {
    it('Creating a document triggers entry.create', async () => {
      const created = await nextEvent('entry.create');

      await documents(ctx.server, ARTICLE_UID, 'create', { data: articleData });

      expect(await created()).toMatchObject(eventPayload);
    });
  });

  describe('Update', () => {
    it('Updating a document locale triggers entry.update', async () => {
      // Create new article
      const article = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: articleData,
      });

      const updated = await nextEvent('entry.update');

      await documents(ctx.server, ARTICLE_UID, 'update', {
        documentId: article.documentId,
        data: {
          title: 'Updated',
        },
      });

      expect(await updated()).toMatchObject({
        ...eventPayload,
        entry: { ...eventPayload.entry, title: 'Updated' },
      });
    });

    it('Updating a new document locale triggers entry.create', async () => {
      // Create new article
      const article = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: articleData,
      });

      const updateEvents = await listen('entry.update');
      const created = await nextEvent('entry.create', (payload) => payload.entry.locale === 'es');

      await documents(ctx.server, ARTICLE_UID, 'update', {
        documentId: article.documentId,
        locale: 'es',
        data: { title: 'Updated' },
      });

      expect(await created()).toMatchObject({
        ...eventPayload,
        entry: { title: 'Updated' },
      });
      // entry.update should not be triggered when creating a new locale
      expect(await updateEvents()).toEqual([]);
    });

    it('Updating and publishing triggers both entry.update and entry.publish', async () => {
      const article = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: articleData,
      });

      const updated = await nextEvent('entry.update');
      const published = await nextEvent('entry.publish');

      await documents(ctx.server, ARTICLE_UID, 'update', {
        documentId: article.documentId,
        data: { title: 'Updated' },
        status: 'published',
      });

      expect(await updated()).toMatchObject({
        entry: { title: 'Updated', publishedAt: null },
      });
      expect(await published()).toMatchObject({
        entry: { title: 'Updated', publishedAt: expect.any(String) },
      });
    });
  });

  describe('Clone', () => {
    it('Cloning a document triggers entry.create', async () => {
      const article = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: articleData,
      });

      // Ignore the original article
      const cloned = await nextEvent('entry.create', (payload) => payload.entry.id !== article.id);

      await documents(ctx.server, ARTICLE_UID, 'clone', {
        documentId: article.documentId,
        data: { title: 'Article copy' },
      });

      expect(await cloned()).toMatchObject({
        ...eventPayload,
        entry: { title: 'Article copy' },
      });
    });
  });

  describe('Delete', () => {
    it('Deleting a document triggers entry.delete', async () => {
      const article = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: articleData,
      });

      const deleted = await nextEvent('entry.delete');

      await documents(ctx.server, ARTICLE_UID, 'delete', { documentId: article.documentId });

      // TODO: Populate relations on delete webhook
      expect(await deleted()).toMatchObject({
        ...eventPayload,
        entry: omit(eventPayload.entry, ['categories']),
      });
    });
  });

  describe('Publish', () => {
    it('Publishing a document triggers entry.publish', async () => {
      const article = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: articleData,
      });

      const published = await nextEvent('entry.publish');

      await documents(ctx.server, ARTICLE_UID, 'publish', { documentId: article.documentId });

      expect(await published()).toMatchObject({
        ...eventPayload,
        entry: {
          publishedAt: expect.any(String),
          categories: [],
        },
      });
    });
  });

  describe('Unpublish', () => {
    it('Unpublishing a document triggers entry.unpublish', async () => {
      const article = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: articleData,
        status: 'published',
      });

      const unpublished = await nextEvent('entry.unpublish');

      await documents(ctx.server, ARTICLE_UID, 'unpublish', { documentId: article.documentId });

      // TODO: Populate relations on unpublish webhook
      expect(await unpublished()).toMatchObject({
        ...eventPayload,
        entry: omit(eventPayload.entry, ['categories']),
      });
    });
  });

  describe('Discard draft', () => {
    it('Discarding a draft triggers entry.draft-discard', async () => {
      const article = await documents<Fixture>(ctx.server, ARTICLE_UID, 'create', {
        data: articleData,
        status: 'published',
      });

      const discarded = await nextEvent('entry.draft-discard');

      await documents(ctx.server, ARTICLE_UID, 'discardDraft', {
        documentId: article.documentId,
      });

      expect(await discarded()).toMatchObject({
        ...eventPayload,
        entry: {
          publishedAt: null,
          categories: [],
        },
      });
    });
  });
});
