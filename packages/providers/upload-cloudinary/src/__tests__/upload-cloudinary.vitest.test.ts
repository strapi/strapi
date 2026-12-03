import { Writable } from 'node:stream';
import { v2 as cloudinary } from 'cloudinary';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import cloudinaryProvider from '../index';

type UploadCallback = (err: unknown, image: unknown) => void;

// Mocks the SDK upload, applying the documented `folder` prefix to the public_id. With
// `resource_type: 'auto'`, Cloudinary detects the type from the file: `detectedResourceType`.
const mockUploadStream = (
  detectedResourceType = 'image',
  method: 'upload_stream' | 'upload_chunked_stream' = 'upload_stream'
) =>
  vi.spyOn(cloudinary.uploader, method).mockImplementation(
    ((
      options: { folder?: string; public_id: string; resource_type?: string; type?: string },
      callback: UploadCallback
    ) =>
      new Writable({
        write: (_chunk, _encoding, done) => done(),
        final(done) {
          const publicId = options.folder
            ? `${options.folder}/${options.public_id}`
            : options.public_id;
          const resourceType =
            options.resource_type && options.resource_type !== 'auto'
              ? options.resource_type
              : detectedResourceType;
          callback(null, {
            public_id: publicId,
            resource_type: resourceType,
            type: options.type ?? 'upload',
            secure_url: 'url',
          });
          done();
        },
      })) as unknown as typeof cloudinary.uploader.upload_stream
  );

const createFiles = (oldPublicId: string) => {
  const newFile = {
    name: 'photo.png',
    hash: 'photo_123',
    ext: '.png',
    mime: 'image/png',
    size: 1,
    sizeInBytes: 1000,
    url: '',
    buffer: Buffer.from('v2'),
    path: undefined as string | undefined,
  };
  const oldFile = {
    ...newFile,
    buffer: undefined,
    provider_metadata: { public_id: oldPublicId, resource_type: 'image' },
  };
  return { newFile, oldFile };
};

describe('Cloudinary provider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('init returns the methods the upload plugin requires', () => {
    const provider = cloudinaryProvider.init({ cloud_name: 'demo' });

    expect(provider.delete).toBeTypeOf('function');
    expect(provider.uploadStream).toBeTypeOf('function');
    expect(provider.upload).toBeTypeOf('function');
  });

  test('delete destroys the stored asset', async () => {
    const destroy = vi.spyOn(cloudinary.uploader, 'destroy').mockResolvedValue({ result: 'ok' });
    const provider = cloudinaryProvider.init({ cloud_name: 'demo' });

    await provider.delete({
      name: 'photo.png',
      hash: 'photo_123',
      mime: 'image/png',
      size: 1,
      sizeInBytes: 1000,
      url: 'https://res.cloudinary.com/demo/image/upload/photo_123.png',
      provider_metadata: { public_id: 'photo_123', resource_type: 'image' },
    });

    expect(destroy).toHaveBeenCalledWith('photo_123', { resource_type: 'image', invalidate: true });
  });

  test('delete destroys the asset with its stored delivery type', async () => {
    const destroy = vi.spyOn(cloudinary.uploader, 'destroy').mockResolvedValue({ result: 'ok' });
    const provider = cloudinaryProvider.init({ cloud_name: 'demo' });

    await provider.delete({
      name: 'photo.png',
      hash: 'photo_123',
      mime: 'image/png',
      size: 1,
      sizeInBytes: 1000,
      url: 'https://res.cloudinary.com/demo/image/private/photo_123.png',
      provider_metadata: { public_id: 'photo_123', resource_type: 'image', type: 'private' },
    });

    expect(destroy).toHaveBeenCalledWith('photo_123', {
      resource_type: 'image',
      type: 'private',
      invalidate: true,
    });
  });

  test('upload stores the delivery type', async () => {
    mockUploadStream();
    const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
    const { newFile } = createFiles('photo_123');

    await provider.upload(newFile, { type: 'private' });

    expect(newFile).toMatchObject({
      provider_metadata: { public_id: 'photo_123', resource_type: 'image', type: 'private' },
    });
  });

  describe('replace', () => {
    let emitWarning: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    });

    const mockDestroy = () =>
      vi.spyOn(cloudinary.uploader, 'destroy').mockResolvedValue({ result: 'ok' });

    test('overwrites a root asset in place', async () => {
      const uploadStream = mockUploadStream();
      const destroy = mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles('photo_123');

      await provider.replaceStream(newFile, oldFile);

      expect(uploadStream.mock.calls[0][0]).toMatchObject({
        public_id: 'photo_123',
        resource_type: 'image',
        type: 'upload',
        overwrite: true,
        invalidate: true,
      });
      expect(newFile).toMatchObject({ provider_metadata: { public_id: 'photo_123' } });
      expect(destroy).not.toHaveBeenCalled();
      expect(emitWarning).not.toHaveBeenCalled();
    });

    // #27665: a folder asset replaced with no options used to move to the root.
    test('keeps a folder asset and its formats at their public_id', async () => {
      const uploadStream = mockUploadStream();
      const destroy = mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const main = createFiles('assets/photo_123');
      const thumbnail = createFiles('assets/thumbnail_photo_123');
      thumbnail.newFile.hash = 'thumbnail_photo_123';

      await provider.replaceStream(main.newFile, main.oldFile);
      await provider.replaceStream(thumbnail.newFile, thumbnail.oldFile);

      expect(uploadStream.mock.calls.map(([options]) => options)).toEqual([
        expect.objectContaining({
          public_id: 'assets/photo_123',
          overwrite: true,
          invalidate: true,
        }),
        expect.objectContaining({
          public_id: 'assets/thumbnail_photo_123',
          overwrite: true,
          invalidate: true,
        }),
      ]);
      expect(uploadStream.mock.calls[0][0]).not.toHaveProperty('folder');
      expect(main.newFile).toMatchObject({ provider_metadata: { public_id: 'assets/photo_123' } });
      expect(thumbnail.newFile).toMatchObject({
        provider_metadata: { public_id: 'assets/thumbnail_photo_123' },
      });
      expect(destroy).not.toHaveBeenCalled();
      expect(emitWarning).not.toHaveBeenCalled();
    });

    test('drops the folder of the file path, so the asset does not move', async () => {
      const uploadStream = mockUploadStream();
      const destroy = mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles('photo_123');
      newFile.path = 'assets';

      await provider.replaceStream(newFile, oldFile);

      expect(uploadStream.mock.calls[0][0]).not.toHaveProperty('folder');
      expect(newFile).toMatchObject({ provider_metadata: { public_id: 'photo_123' } });
      expect(destroy).not.toHaveBeenCalled();
      expect(emitWarning).not.toHaveBeenCalled();
    });

    test('applies the other caller options', async () => {
      const uploadStream = mockUploadStream();
      mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles('assets/photo_123');

      await provider.replace(newFile, oldFile, { tags: ['a'], overwrite: true });

      expect(uploadStream.mock.calls[0][0]).toMatchObject({ tags: ['a'] });
      expect(emitWarning).not.toHaveBeenCalled();
    });

    test.each([
      ['at the root', 'photo_123'],
      ['in a folder', 'assets/photo_123'],
    ])('destroys the old image when a video replaces it %s', async (_where, publicId) => {
      const uploadStream = mockUploadStream('video');
      const destroy = mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles(publicId);
      newFile.mime = 'video/mp4';

      await provider.replaceStream(newFile, oldFile);

      expect(uploadStream.mock.calls[0][0]).toMatchObject({
        public_id: publicId,
        resource_type: 'auto',
      });
      expect(newFile).toMatchObject({
        provider_metadata: { public_id: publicId, resource_type: 'video' },
      });
      expect(destroy).toHaveBeenCalledWith(publicId, { resource_type: 'image', invalidate: true });
    });

    test('treats a stored asset without resource_type as an image', async () => {
      mockUploadStream('video');
      const destroy = mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles('photo_123');
      const legacyOldFile = { ...oldFile, provider_metadata: { public_id: 'photo_123' } };

      await provider.replaceStream(newFile, legacyOldFile);

      expect(destroy).toHaveBeenCalledWith('photo_123', {
        resource_type: 'image',
        invalidate: true,
      });
    });

    test('keeps an image without stored resource_type in place', async () => {
      mockUploadStream();
      const destroy = mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles('photo_123');
      const legacyOldFile = { ...oldFile, provider_metadata: { public_id: 'photo_123' } };

      await provider.replaceStream(newFile, legacyOldFile);

      expect(destroy).not.toHaveBeenCalled();
    });

    test('keeps the stored delivery type in place', async () => {
      const uploadStream = mockUploadStream();
      const destroy = mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles('assets/photo_123');
      const privateOldFile = {
        ...oldFile,
        provider_metadata: { ...oldFile.provider_metadata, type: 'private' },
      };

      await provider.replaceStream(newFile, privateOldFile);

      expect(uploadStream.mock.calls[0][0]).toMatchObject({
        public_id: 'assets/photo_123',
        type: 'private',
      });
      expect(newFile).toMatchObject({ provider_metadata: { type: 'private' } });
      expect(destroy).not.toHaveBeenCalled();
    });

    test('uses the caller type for a row stored without a delivery type', async () => {
      const uploadStream = mockUploadStream();
      const destroy = mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles('assets/photo_123');

      await provider.replaceStream(newFile, oldFile, { type: 'private' });

      expect(uploadStream.mock.calls[0][0]).toMatchObject({
        public_id: 'assets/photo_123',
        type: 'private',
      });
      expect(newFile).toMatchObject({ provider_metadata: { type: 'private' } });
      expect(destroy).not.toHaveBeenCalled();
      expect(emitWarning).not.toHaveBeenCalled();
    });

    test('destroys a row stored without a delivery type with the caller type', async () => {
      mockUploadStream('video');
      const destroy = mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles('photo_123');
      newFile.mime = 'video/mp4';

      await provider.replaceStream(newFile, oldFile, { type: 'private' });

      expect(destroy).toHaveBeenCalledWith('photo_123', {
        resource_type: 'image',
        type: 'private',
        invalidate: true,
      });
    });

    test.each([
      ['raw', 'application/pdf'],
      ['image', 'image/png'],
      ['video', 'video/mp4'],
      ['video', 'audio/mpeg'],
    ])(
      'keeps a stored resource_type %s when the new file (%s) is of the same kind',
      async (resourceType, mime) => {
        const uploadStream = mockUploadStream('image');
        const destroy = mockDestroy();
        const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
        const { newFile, oldFile } = createFiles('photo_123');
        newFile.mime = mime;
        const typedOldFile = {
          ...oldFile,
          provider_metadata: { public_id: 'photo_123', resource_type: resourceType },
        };

        await provider.replaceStream(newFile, typedOldFile);

        expect(uploadStream.mock.calls[0][0]).toMatchObject({
          public_id: 'photo_123',
          resource_type: resourceType,
        });
        expect(newFile).toMatchObject({ provider_metadata: { resource_type: resourceType } });
        expect(destroy).not.toHaveBeenCalled();
      }
    );

    test('treats a null options argument like no options', async () => {
      const uploadStream = mockUploadStream();
      const destroy = mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles('assets/photo_123');

      await expect(provider.replaceStream(newFile, oldFile, null)).resolves.toBeUndefined();

      expect(uploadStream.mock.calls[0][0]).toMatchObject({
        public_id: 'assets/photo_123',
        type: 'upload',
      });
      expect(destroy).not.toHaveBeenCalled();
    });

    test('destroys the old asset with its stored delivery type when it is another asset', async () => {
      mockUploadStream('video');
      const destroy = mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles('photo_123');
      newFile.mime = 'video/mp4';
      const privateOldFile = {
        ...oldFile,
        provider_metadata: { ...oldFile.provider_metadata, type: 'private' },
      };

      await provider.replaceStream(newFile, privateOldFile);

      expect(destroy).toHaveBeenCalledWith('photo_123', {
        resource_type: 'image',
        type: 'private',
        invalidate: true,
      });
    });

    describe('overridden options', () => {
      test('warns once per key when the in-place replace overrides it', async () => {
        const uploadStream = mockUploadStream();
        mockDestroy();
        const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
        const options = {
          public_id: 'other',
          folder: 'elsewhere',
          type: 'authenticated',
          overwrite: false,
          invalidate: false,
        } as const;

        // `type` is overridden only when the row stores one.
        const withStoredType = (oldPublicId: string) => {
          const files = createFiles(oldPublicId);
          files.oldFile.provider_metadata = { ...files.oldFile.provider_metadata, type: 'upload' };
          return files;
        };
        const first = withStoredType('assets/photo_123');
        await provider.replaceStream(first.newFile, first.oldFile, options);
        const second = withStoredType('assets/photo_123');
        await provider.replaceStream(second.newFile, second.oldFile, options);

        expect(uploadStream.mock.calls[0][0]).toMatchObject({
          public_id: 'assets/photo_123',
          type: 'upload',
          overwrite: true,
          invalidate: true,
        });
        expect(uploadStream.mock.calls[0][0]).not.toHaveProperty('folder');
        const warnings = emitWarning.mock.calls.map(([message]) => message);
        expect(warnings).toHaveLength(5);
        for (const key of Object.keys(options)) {
          expect(warnings).toContainEqual(expect.stringContaining(`"${key}"`));
        }
      });

      test('does not warn about options that match the in-place replace', async () => {
        mockUploadStream();
        mockDestroy();
        const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
        const { newFile, oldFile } = createFiles('assets/photo_123');

        await provider.replaceStream(newFile, oldFile, {
          public_id: 'assets/photo_123',
          folder: 'assets/',
          type: 'upload',
          overwrite: true,
          invalidate: true,
        });

        expect(emitWarning).not.toHaveBeenCalled();
      });

      test('does not warn when the asset is not overwritten in place', async () => {
        const uploadStream = mockUploadStream();
        mockDestroy();
        const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
        const { newFile, oldFile } = createFiles('legacy_name');

        await provider.replaceStream(newFile, oldFile, { folder: 'assets', overwrite: false });

        expect(uploadStream.mock.calls[0][0]).toMatchObject({ folder: 'assets', overwrite: false });
        expect(emitWarning).not.toHaveBeenCalled();
      });
    });

    test('uploads with the caller options and destroys the old asset when its public_id is not the hash', async () => {
      const uploadStream = mockUploadStream();
      const destroy = mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles('legacy_name');

      await provider.replaceStream(newFile, oldFile, { folder: 'assets' });

      expect(uploadStream.mock.calls[0][0]).toMatchObject({
        public_id: 'photo_123',
        folder: 'assets',
      });
      expect(newFile).toMatchObject({ provider_metadata: { public_id: 'assets/photo_123' } });
      expect(destroy).toHaveBeenCalledWith('legacy_name', {
        resource_type: 'image',
        invalidate: true,
      });
    });

    test('does not treat a public_id that only ends with the hash as the same asset', async () => {
      mockUploadStream();
      const destroy = mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles('other_photo_123');

      await provider.replaceStream(newFile, oldFile);

      expect(newFile).toMatchObject({ provider_metadata: { public_id: 'photo_123' } });
      expect(destroy).toHaveBeenCalledWith('other_photo_123', expect.anything());
    });

    test('uploads without destroying when the old file has no provider_metadata', async () => {
      mockUploadStream();
      const destroy = mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles('photo_123');
      const { provider_metadata: _metadata, ...oldFileWithoutMetadata } = oldFile;

      await provider.replaceStream(newFile, oldFileWithoutMetadata);

      expect(newFile).toMatchObject({ provider_metadata: { public_id: 'photo_123' } });
      expect(destroy).not.toHaveBeenCalled();
    });

    test('overwrites in place with a chunked upload for large files', async () => {
      const uploadChunkedStream = mockUploadStream('image', 'upload_chunked_stream');
      const destroy = mockDestroy();
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles('assets/photo_123');
      newFile.size = 1000 * 99;

      await provider.replaceStream(newFile, oldFile);

      expect(uploadChunkedStream.mock.calls[0][0]).toMatchObject({
        public_id: 'assets/photo_123',
        overwrite: true,
        invalidate: true,
      });
      expect(destroy).not.toHaveBeenCalled();
    });

    // The upload plugin replaces the main file and its formats in one Promise.all and updates the
    // file row only when all of them resolve, so a failed format must leave every asset in place.
    test('a failed format replace keeps the asset the file row points at', async () => {
      const stored = new Set(['assets/photo_123', 'assets/thumbnail_photo_123']);
      vi.spyOn(cloudinary.uploader, 'upload_stream').mockImplementation(
        ((options: { public_id: string }, callback: UploadCallback) =>
          new Writable({
            write: (_chunk, _encoding, done) => done(),
            final(done) {
              if (options.public_id.endsWith('thumbnail_photo_123')) {
                callback(new Error('network error'), undefined);
              } else {
                stored.add(options.public_id);
                callback(null, {
                  public_id: options.public_id,
                  resource_type: 'image',
                  type: 'upload',
                  secure_url: 'url',
                });
              }
              done();
            },
          })) as unknown as typeof cloudinary.uploader.upload_stream
      );
      vi.spyOn(cloudinary.uploader, 'destroy').mockImplementation((async (publicId: string) => ({
        result: stored.delete(publicId) ? 'ok' : 'not found',
      })) as unknown as typeof cloudinary.uploader.destroy);
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const main = createFiles('assets/photo_123');
      const thumbnail = createFiles('assets/thumbnail_photo_123');
      thumbnail.newFile.hash = 'thumbnail_photo_123';

      const results = await Promise.allSettled([
        provider.replaceStream(main.newFile, main.oldFile),
        provider.replaceStream(thumbnail.newFile, thumbnail.oldFile),
      ]);

      expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected']);
      expect(stored).toEqual(new Set(['assets/photo_123', 'assets/thumbnail_photo_123']));
    });

    test('rejects when destroying the old asset fails', async () => {
      mockUploadStream();
      vi.spyOn(cloudinary.uploader, 'destroy').mockRejectedValue(new Error('boom'));
      const provider = cloudinaryProvider.init({ cloud_name: 'demo' });
      const { newFile, oldFile } = createFiles('legacy_name');

      await expect(provider.replaceStream(newFile, oldFile)).rejects.toThrow(
        'Error deleting on cloudinary: boom'
      );
    });
  });
});
