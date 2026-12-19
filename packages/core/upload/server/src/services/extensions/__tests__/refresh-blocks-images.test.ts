import type { UID } from '@strapi/types';

import extensions from '..';
import { refreshEntityBlocksImages } from '../utils';

const modelUID = 'api::article.article' as UID.ContentType;
const componentUID = 'shared.media' as UID.Component;

const models = {
  [modelUID]: {
    uid: modelUID,
    attributes: {
      title: { type: 'string' },
      blocks: { type: 'blocks' },
      component: { type: 'component', component: componentUID },
      dynamicZone: { type: 'dynamiczone', components: [componentUID] },
    },
  },
  [componentUID]: {
    uid: componentUID,
    attributes: {
      label: { type: 'string' },
      blocks: { type: 'blocks' },
    },
  },
} as const;

/** An image node as the Blocks editor stored it when the image was inserted. */
const storedImage = (overrides: Record<string, unknown> = {}) => ({
  name: 'photo.png',
  alternativeText: 'Old alt text',
  url: 'http://localhost:1337/uploads/photo_abc123.png',
  caption: null,
  width: 1400,
  height: 900,
  formats: {
    large: { url: '/uploads/large_photo_abc123.png', width: 1000, height: 643 },
    medium: { url: '/uploads/medium_photo_abc123.png', width: 750, height: 482 },
  },
  hash: 'photo_abc123',
  ext: '.png',
  mime: 'image/png',
  size: 150.5,
  previewUrl: null,
  provider: 'local',
  provider_metadata: null,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
  ...overrides,
});

const imageNode = (image: Record<string, unknown> = storedImage()) => ({
  type: 'image',
  image,
  children: [{ type: 'text', text: '' }],
});

/** The file row after the media was replaced with a smaller image. */
const currentFile = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  name: 'photo.png',
  alternativeText: '',
  url: '/uploads/photo_abc123.png',
  caption: null,
  width: 700,
  height: 450,
  formats: {
    small: { url: '/uploads/small_photo_abc123.png', width: 500, height: 321 },
  },
  hash: 'photo_abc123',
  ext: '.png',
  mime: 'image/png',
  size: 75.2,
  previewUrl: null,
  provider: 'local',
  provider_metadata: null,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-06-01T00:00:00.000Z',
  folderPath: '/private',
  folder: { id: 2, name: 'Private' },
  ...overrides,
});

let dbFindMany: jest.Mock;

const setupStrapi = () => {
  dbFindMany = jest.fn().mockResolvedValue([]);

  global.strapi = {
    db: { query: jest.fn(() => ({ findMany: dbFindMany })) },
    documents: { use: jest.fn() },
    getModel: jest.fn((uid: keyof typeof models) => models[uid]),
  } as any;
};

describe('Upload | extensions | refresh blocks images', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setupStrapi();
  });

  describe('refreshEntityBlocksImages', () => {
    test('rebuilds the image snapshot from the current file row', async () => {
      dbFindMany.mockResolvedValue([currentFile()]);

      const entity = { blocks: [imageNode()] };
      const result: any = await refreshEntityBlocksImages(entity, modelUID);

      expect(result.blocks[0].image).toMatchObject({
        name: 'photo.png',
        alternativeText: 'photo.png',
        // The absolute url stored by the editor is kept for a same-provider replace
        url: 'http://localhost:1337/uploads/photo_abc123.png',
        width: 700,
        height: 450,
        formats: {
          small: { url: '/uploads/small_photo_abc123.png', width: 500, height: 321 },
        },
        hash: 'photo_abc123',
        size: 75.2,
        updatedAt: '2024-06-01T00:00:00.000Z',
      });

      // Formats the new image no longer generates are gone
      expect(result.blocks[0].image.formats.large).toBeUndefined();
      expect(result.blocks[0].image.formats.medium).toBeUndefined();

      // The stored value is never mutated
      expect(entity.blocks[0].image.width).toBe(1400);
      expect((entity.blocks[0].image.formats as any).large).toBeDefined();
    });

    test('only keeps the fields a blocks image stores', async () => {
      dbFindMany.mockResolvedValue([currentFile()]);

      const result: any = await refreshEntityBlocksImages({ blocks: [imageNode()] }, modelUID);

      expect(result.blocks[0].image).not.toHaveProperty('id');
      expect(result.blocks[0].image).not.toHaveProperty('folderPath');
      expect(result.blocks[0].image).not.toHaveProperty('folder');
    });

    test('uses the file url when the provider changed', async () => {
      dbFindMany.mockResolvedValue([
        currentFile({
          provider: 'aws-s3',
          url: 'https://bucket.example.com/photo_abc123.png',
        }),
      ]);

      const result: any = await refreshEntityBlocksImages({ blocks: [imageNode()] }, modelUID);

      expect(result.blocks[0].image.url).toBe('https://bucket.example.com/photo_abc123.png');
      expect(result.blocks[0].image.provider).toBe('aws-s3');
    });

    test('removes image nodes whose media was deleted', async () => {
      dbFindMany.mockResolvedValue([]);

      const entity = {
        blocks: [
          { type: 'paragraph', children: [{ type: 'text', text: 'Before' }] },
          imageNode(),
          { type: 'paragraph', children: [{ type: 'text', text: 'After' }] },
        ],
      };

      const result: any = await refreshEntityBlocksImages(entity, modelUID);

      expect(result.blocks).toHaveLength(2);
      expect(result.blocks.map((node: any) => node.type)).toEqual(['paragraph', 'paragraph']);
    });

    test('removes image nodes whose file is no longer an image', async () => {
      dbFindMany.mockResolvedValue([currentFile({ mime: 'application/pdf', formats: null })]);

      const result: any = await refreshEntityBlocksImages({ blocks: [imageNode()] }, modelUID);

      expect(result.blocks).toEqual([]);
    });

    test('leaves image nodes without a hash untouched and makes no query', async () => {
      const external = imageNode({ url: 'https://example.com/photo.png', name: 'photo.png' });
      delete (external.image as Record<string, unknown>).hash;
      const emptyHash = imageNode({ url: 'https://example.com/other.png', hash: '' });

      const result: any = await refreshEntityBlocksImages(
        { blocks: [external, emptyHash] },
        modelUID
      );

      expect(result.blocks).toEqual([external, emptyHash]);
      expect(dbFindMany).not.toHaveBeenCalled();
    });

    test('refreshes blocks nested in components and dynamic zones with a single query', async () => {
      dbFindMany.mockResolvedValue([
        currentFile(),
        currentFile({ hash: 'other_hash', url: '/uploads/other_hash.png' }),
      ]);

      const entity = {
        blocks: [imageNode()],
        component: { blocks: [imageNode(storedImage({ hash: 'other_hash' }))] },
        dynamicZone: [
          {
            __component: componentUID,
            blocks: [imageNode(storedImage({ hash: 'other_hash' }))],
          },
        ],
      };

      const result: any = await refreshEntityBlocksImages(entity, modelUID);

      expect(result.blocks[0].image.width).toBe(700);
      expect(result.component.blocks[0].image.width).toBe(700);
      expect(result.dynamicZone[0].blocks[0].image.width).toBe(700);

      expect(dbFindMany).toHaveBeenCalledTimes(1);
      expect(dbFindMany).toHaveBeenCalledWith({
        where: { hash: { $in: expect.arrayContaining(['photo_abc123', 'other_hash']) } },
      });
    });
  });

  describe('refreshBlocksImagesOnDocumentService middleware', () => {
    const getMiddleware = async (): Promise<(ctx: any, next: any) => Promise<any>> => {
      await extensions.refreshBlocksImagesOnDocumentService();

      return jest.mocked(global.strapi.documents.use).mock.calls[0][0] as any;
    };

    test('refreshes every entry of a findMany result', async () => {
      dbFindMany.mockResolvedValue([currentFile()]);
      const middleware = await getMiddleware();

      const ctx: any = { uid: modelUID, action: 'findMany', params: {} };
      const next = jest.fn(async () => [{ blocks: [imageNode()] }, { blocks: [imageNode()] }]);

      const result: any = await middleware(ctx, next);

      expect(result).toHaveLength(2);
      result.forEach((entry: any) => {
        expect(entry.blocks[0].image.width).toBe(700);
      });
      expect(dbFindMany).toHaveBeenCalledTimes(1);
    });

    test('refreshes the entry returned by findOne', async () => {
      dbFindMany.mockResolvedValue([currentFile()]);
      const middleware = await getMiddleware();

      const ctx: any = { uid: modelUID, action: 'findOne', params: {} };
      const next = jest.fn(async () => ({ blocks: [imageNode()] }));

      const result: any = await middleware(ctx, next);

      expect(result.blocks[0].image.width).toBe(700);
    });

    test('refreshes the entries of a delete result', async () => {
      dbFindMany.mockResolvedValue([currentFile()]);
      const middleware = await getMiddleware();

      const ctx: any = { uid: modelUID, action: 'delete', params: {} };
      const next = jest.fn(async () => ({ entries: [{ blocks: [imageNode()] }] }));

      const result: any = await middleware(ctx, next);

      expect(result.entries[0].blocks[0].image.width).toBe(700);
    });

    test('leaves actions without entries untouched', async () => {
      const middleware = await getMiddleware();

      const ctx: any = { uid: modelUID, action: 'count', params: {} };
      const next = jest.fn(async () => 3);

      await expect(middleware(ctx, next)).resolves.toBe(3);
      expect(dbFindMany).not.toHaveBeenCalled();
    });
  });
});
