import type { ReadStream } from 'node:fs';
import { v2 as cloudinary, ConfigOptions, UploadApiOptions } from 'cloudinary';
import intoStream from 'into-stream';
import * as utils from '@strapi/utils';
import type { Providers } from '@strapi/types';

interface File {
  name: string;
  alternativeText?: string;
  caption?: string;
  width?: number;
  height?: number;
  formats?: Record<string, unknown>;
  hash: string;
  ext?: string;
  mime: string;
  size: number;
  sizeInBytes: number;
  url: string;
  previewUrl?: string;
  path?: string;
  provider?: string;
  provider_metadata?: Record<string, unknown>;
  stream?: ReadStream;
  buffer?: Buffer;
}

const providerModule = {
  init(options: ConfigOptions) {
    cloudinary.config(options);

    // `pinnedConfig` comes after the caller options, so they cannot override it. A `folder: undefined`
    // there removes the folder, which also drops a folder set from `file.path`.
    const upload = (
      file: File,
      customConfig = {},
      pinnedConfig: Partial<UploadApiOptions> = {}
    ): Promise<void> => {
      return new Promise((resolve, reject) => {
        const config: Partial<UploadApiOptions> = {
          resource_type: 'auto',
          public_id: file.hash,
        };

        if (file.ext) {
          config.filename = `${file.hash}${file.ext}`;
        }

        if (file.path) {
          config.folder = file.path;
        }

        // For files smaller than 99 MB use regular upload as it tends to be faster
        // and fallback to chunked upload for larger files as that's required by Cloudinary.
        // https://support.cloudinary.com/hc/en-us/community/posts/360009586100-Upload-movie-video-with-large-size?page=1#community_comment_360002140099
        // The Cloudinary's max limit for regular upload is actually 100 MB but add some headroom
        // for size counting shenanigans. (Strapi provides the size in kilobytes rounded to two decimal places here).
        const uploadMethod =
          file.size && file.size < 1000 * 99
            ? cloudinary.uploader.upload_stream
            : cloudinary.uploader.upload_chunked_stream;

        const uploadConfig: Partial<UploadApiOptions> = {
          ...config,
          ...customConfig,
          ...pinnedConfig,
        };
        if ('folder' in pinnedConfig && pinnedConfig.folder === undefined) {
          delete uploadConfig.folder;
        }

        const uploadStream = uploadMethod(uploadConfig, (err, image) => {
          if (err) {
            if (err.message.includes('File size too large')) {
              reject(new utils.errors.PayloadTooLargeError());
            } else {
              reject(new Error(`Error uploading to cloudinary: ${err.message}`));
            }
            return;
          }

          if (!image) {
            return;
          }

          if (image.resource_type === 'video') {
            file.previewUrl = cloudinary.url(`${image.public_id}.gif`, {
              video_sampling: 6,
              delay: 200,
              width: 250,
              crop: 'scale',
              resource_type: 'video',
            });
          }

          file.url = image.secure_url;
          file.provider_metadata = {
            public_id: image.public_id,
            resource_type: image.resource_type,
            type: image.type,
          };

          resolve();
        });

        if (file.stream) {
          file.stream.pipe(uploadStream);
        } else if (file.buffer) {
          intoStream(file.buffer).pipe(uploadStream);
        } else {
          throw new Error('Missing file stream or buffer');
        }
      });
    };

    // Options the in-place replace overrides, warned about once per key.
    const warnedOverrides = new Set<string>();
    const warnOverride = (key: string, reason: string) => {
      if (warnedOverrides.has(key)) {
        return;
      }
      warnedOverrides.add(key);
      process.emitWarning(
        `The Cloudinary provider ignores the "${key}" replace option: ${reason}. The asset is overwritten in place.`
      );
    };

    const replace = async (
      newFile: File,
      oldFile: File,
      customConfig: Partial<UploadApiOptions> = {}
    ): Promise<void> => {
      const {
        public_id: oldPublicId,
        resource_type: oldResourceType,
        type: oldType,
      } = oldFile.provider_metadata ?? {};
      // Rows stored before `type` was recorded were uploaded with Cloudinary's default.
      const oldDeliveryType = (oldType || 'upload') as string;

      // The upload plugin keeps the hash on a replace, so an old asset stored at the hash, at the
      // root or in a folder, can be overwritten where it is.
      const inPlace =
        typeof oldPublicId === 'string' &&
        (oldPublicId === newFile.hash || oldPublicId.endsWith(`/${newFile.hash}`));

      if (inPlace) {
        if (customConfig.public_id !== undefined && customConfig.public_id !== oldPublicId) {
          warnOverride('public_id', 'the asset keeps its public_id');
        }
        if (customConfig.folder !== undefined) {
          warnOverride('folder', 'the asset stays in its folder');
        }
        if (customConfig.type !== undefined && customConfig.type !== oldDeliveryType) {
          warnOverride('type', 'the asset keeps its delivery type');
        }
        if (customConfig.overwrite === false) {
          warnOverride('overwrite', 'a replace overwrites the asset');
        }
        if (customConfig.invalidate === false) {
          warnOverride('invalidate', 'a replace invalidates the CDN cache');
        }

        // `resource_type` stays `auto`: a file of another type, such as a video over an image,
        // makes a separate asset under the same public_id, and the old one is destroyed below.
        await upload(newFile, customConfig, {
          public_id: oldPublicId,
          folder: undefined,
          type: oldDeliveryType,
          overwrite: true,
          invalidate: true,
        });
      } else {
        await upload(newFile, customConfig);
      }

      // Cloudinary identifies an asset by its public_id, resource_type and delivery type together.
      // Destroy the old asset only when the new one is a different asset, or the new one would be
      // deleted.
      const {
        public_id: newPublicId,
        resource_type: newResourceType,
        type: newType,
      } = newFile.provider_metadata ?? {};
      const oldAssetResourceType = (oldResourceType || 'image') as string;
      if (
        oldPublicId &&
        (newPublicId !== oldPublicId ||
          newResourceType !== oldAssetResourceType ||
          (newType || 'upload') !== oldDeliveryType)
      ) {
        try {
          await cloudinary.uploader.destroy(`${oldPublicId}`, {
            resource_type: oldAssetResourceType,
            ...(oldType ? { type: oldType as string } : {}),
            invalidate: true,
          });
        } catch (error) {
          if (error instanceof Error) {
            throw new Error(`Error deleting on cloudinary: ${error.message}`);
          }
          throw error;
        }
      }
    };

    return {
      uploadStream(file: File, customConfig = {}) {
        return upload(file, customConfig);
      },
      upload(file: File, customConfig = {}) {
        return upload(file, customConfig);
      },
      replaceStream(newFile: File, oldFile: File, customConfig = {}) {
        return replace(newFile, oldFile, customConfig);
      },
      replace(newFile: File, oldFile: File, customConfig = {}) {
        return replace(newFile, oldFile, customConfig);
      },
      async delete(file: File, customConfig = {}) {
        try {
          const {
            resource_type: resourceType,
            public_id: publicId,
            type,
          } = file.provider_metadata ?? {};
          const deleteConfig = {
            resource_type: (resourceType || 'image') as string,
            ...(type ? { type: type as string } : {}),
            invalidate: true,
            ...customConfig,
          };

          const response = await cloudinary.uploader.destroy(`${publicId}`, deleteConfig);

          if (response.result !== 'ok' && response.result !== 'not found') {
            throw new Error(response.result);
          }
        } catch (error) {
          if (error instanceof Error) {
            throw new Error(`Error deleting on cloudinary: ${error.message}`);
          }

          throw error;
        }
      },
    };
  },
};

// Checked apart from its declaration, so the contract does not re-type the parameters the
// provider leaves to inference.
providerModule satisfies Providers.Upload.Factory<ConfigOptions>;

export default providerModule;
