import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Context } from 'koa';
import type { Core } from '@strapi/types';

import createSchemaController from '../schema';
import { createReloader, flushReload } from './reloader.test.utils';

const schemaService = vi.hoisted(() => ({
  getSchema: vi.fn(),
  updateSchema: vi.fn(),
}));

const validateUpdateSchema = vi.hoisted(() => vi.fn());

vi.mock('../../utils', () => ({ getService: vi.fn(() => schemaService) }));
vi.mock('../validation/schema', () => ({ validateUpdateSchema }));

const data = {
  components: [],
  contentTypes: [{ action: 'update', uid: 'api::article.article', attributes: [] }],
  contentStructure: undefined,
};

const createContext = () =>
  ({
    request: { body: { data } },
    send: vi.fn(),
    conflict: vi.fn(),
  }) as unknown as Context;

describe('schema controller', () => {
  let reloader: ReturnType<typeof createReloader>;
  let config: Record<string, unknown>;
  const telemetry = { send: vi.fn() };

  const createStrapi = () =>
    ({
      reload: reloader.reload,
      config: { get: vi.fn((key: string) => config[key]) },
      contentTypes: {
        'api::article.article': {
          kind: 'collectionType',
          options: { draftAndPublish: false },
          attributes: {},
        },
      },
      telemetry,
    }) as unknown as Core.Strapi;

  beforeEach(() => {
    vi.clearAllMocks();
    telemetry.send.mockResolvedValue(true);
    validateUpdateSchema.mockResolvedValue({ data });
    reloader = createReloader();
    config = {};
  });

  describe('getSchema', () => {
    const schema = {
      contentTypes: {},
      components: {},
      contentStructure: null,
      settings: { renameMigrations: { attributes: 'prompt-before-save' } },
    };

    beforeEach(() => {
      schemaService.getSchema.mockResolvedValue(schema);
    });

    it.each([
      ['unset', undefined, false],
      ['false', false, false],
      ['a non-boolean value', 'true', false],
      ['true', true, true],
    ])(
      'exposes strictRelations as %s => %s alongside the existing settings',
      async (_label, value, expected) => {
        config['api.documents.strictRelations'] = value;
        const controller = createSchemaController({ strapi: createStrapi() });
        const ctx = createContext();

        await controller.getSchema(ctx);

        expect(ctx.send).toHaveBeenCalledWith({
          data: {
            ...schema,
            settings: {
              renameMigrations: { attributes: 'prompt-before-save' },
              strictRelations: expected,
            },
          },
        });
      }
    );
  });

  describe('updateSchema', () => {
    it('turns the file watcher back on when the update is refused', async () => {
      schemaService.updateSchema.mockRejectedValueOnce(new Error('refused'));
      const controller = createSchemaController({ strapi: createStrapi() });
      const ctx = createContext();

      await controller.updateSchema(ctx);

      expect(ctx.send).toHaveBeenCalledWith({ error: 'refused' }, 400);
      expect(reloader.reload.isWatching).toBe(true);
    });

    it('restarts the server after a valid update that follows a refused one', async () => {
      schemaService.updateSchema.mockRejectedValueOnce(new Error('refused'));
      const controller = createSchemaController({ strapi: createStrapi() });

      await controller.updateSchema(createContext());
      const ctx = createContext();
      await controller.updateSchema(ctx);
      await flushReload();

      expect(ctx.conflict).not.toHaveBeenCalled();
      expect(schemaService.updateSchema).toHaveBeenCalledTimes(2);
      expect(reloader.send).toHaveBeenCalledWith('reload');
    });

    it('keeps the watcher off until the server restarts after a successful update', async () => {
      schemaService.updateSchema.mockResolvedValueOnce(undefined);
      const controller = createSchemaController({ strapi: createStrapi() });
      const ctx = createContext();

      await controller.updateSchema(ctx);
      await flushReload();

      expect(ctx.body).toEqual({});
      expect(reloader.reload.isWatching).toBe(false);
      expect(reloader.send).toHaveBeenCalledTimes(1);
    });

    it('sends didUpdateCTBSchemaBatch with the counts after a successful update', async () => {
      validateUpdateSchema.mockResolvedValueOnce({
        data: {
          components: [],
          contentTypes: [
            {
              action: 'update',
              uid: 'api::article.article',
              draftAndPublish: true,
              attributes: [],
            },
          ],
        },
      });
      const controller = createSchemaController({ strapi: createStrapi() });

      await controller.updateSchema(createContext());

      expect(telemetry.send).toHaveBeenCalledTimes(2);
      expect(telemetry.send).toHaveBeenCalledWith('didUpdateCTBSchemaBatch', {
        eventProperties: expect.objectContaining({ success: true, editedContentTypes: 1 }),
      });
      expect(telemetry.send).toHaveBeenCalledWith('didChangeContentTypeSetting', {
        eventProperties: {
          kind: 'collectionType',
          setting: 'draftAndPublish',
          oldValue: false,
          newValue: true,
        },
      });
    });

    it('sends didCreateContentType for each content type the update creates', async () => {
      validateUpdateSchema.mockResolvedValueOnce({
        data: {
          components: [],
          contentTypes: [
            {
              action: 'create',
              uid: 'api::post.post',
              kind: 'collectionType',
              draftAndPublish: true,
              pluginOptions: { i18n: { localized: true } },
              attributes: [],
            },
          ],
        },
      });
      const controller = createSchemaController({ strapi: createStrapi() });

      await controller.updateSchema(createContext());

      expect(telemetry.send).toHaveBeenCalledWith('didCreateContentType', {
        eventProperties: { kind: 'collectionType', hasDraftAndPublish: true, localized: true },
      });
    });

    it('restarts the server only once every telemetry event settles', async () => {
      validateUpdateSchema.mockResolvedValueOnce({
        data: {
          components: [],
          contentTypes: [
            {
              action: 'update',
              uid: 'api::article.article',
              draftAndPublish: true,
              attributes: [],
            },
          ],
        },
      });
      let settle: (value: boolean) => void = () => {};
      // The batch event settles at once, the setting event waits
      telemetry.send.mockResolvedValueOnce(true).mockReturnValueOnce(
        new Promise<boolean>((resolve) => {
          settle = resolve;
        })
      );
      const controller = createSchemaController({ strapi: createStrapi() });

      await controller.updateSchema(createContext());
      await flushReload();
      expect(reloader.send).not.toHaveBeenCalled();

      settle(true);
      await flushReload();
      expect(reloader.send).toHaveBeenCalledWith('reload');
    });

    it('sends didUpdateCTBSchemaBatch with success false when the update is refused', async () => {
      schemaService.updateSchema.mockRejectedValueOnce(new Error('refused'));
      const controller = createSchemaController({ strapi: createStrapi() });

      await controller.updateSchema(createContext());

      expect(telemetry.send).toHaveBeenCalledTimes(1);
      expect(telemetry.send).toHaveBeenCalledWith('didUpdateCTBSchemaBatch', {
        eventProperties: expect.objectContaining({ success: false, editedContentTypes: 1 }),
      });
    });

    it('sends no event for a request that conflicts with one in progress', async () => {
      let finishWrite: () => void = () => {};
      schemaService.updateSchema.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finishWrite = resolve;
        })
      );
      const controller = createSchemaController({ strapi: createStrapi() });

      const pending = controller.updateSchema(createContext());
      const ctx = createContext();
      await controller.updateSchema(ctx);

      expect(ctx.conflict).toHaveBeenCalled();
      expect(telemetry.send).not.toHaveBeenCalled();

      finishWrite();
      await pending;

      // Only the first request, which did the write, sends an event
      expect(telemetry.send).toHaveBeenCalledTimes(1);
    });

    it('leaves the watcher alone when the payload is invalid', async () => {
      reloader.reload.isWatching = false;
      validateUpdateSchema.mockRejectedValueOnce(new Error('invalid'));
      const controller = createSchemaController({ strapi: createStrapi() });
      const ctx = createContext();

      await controller.updateSchema(ctx);

      expect(ctx.send).toHaveBeenCalledWith({ error: 'invalid' }, 400);
      expect(schemaService.updateSchema).not.toHaveBeenCalled();
      expect(reloader.reload.isWatching).toBe(false);
    });

    it('sends didUpdateCTBSchemaBatch with success false and no counts when the payload is invalid', async () => {
      validateUpdateSchema.mockRejectedValueOnce(new Error('invalid'));
      const controller = createSchemaController({ strapi: createStrapi() });

      await controller.updateSchema(createContext());

      expect(telemetry.send).toHaveBeenCalledTimes(1);
      // The counts come from a valid payload, so an invalid one sends none
      expect(telemetry.send).toHaveBeenCalledWith('didUpdateCTBSchemaBatch', {
        eventProperties: { success: false },
      });
    });
  });
});
