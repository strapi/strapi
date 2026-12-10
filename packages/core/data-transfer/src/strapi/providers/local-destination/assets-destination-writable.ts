import { Writable, Readable } from 'stream';
import type { Core } from '@strapi/types';

import type { IAsset, IFile } from '../../../types';
import type { Transaction } from '../../../types/utils';
import { getUploadProviderName } from '../../utils/upload-provider-name';

export interface CreateAssetsDestinationWritableOptions {
  strapi: Core.Strapi;
  transaction: Transaction;
  resolveUploadFileId: (metadata: { id: number }) => number | undefined;
  restoreMediaEntitiesContent: boolean;
  removeAssetsBackup: () => Promise<void>;
}

/**
 * Writable for restoring upload assets during a local push destination transfer.
 *
 * Design constraints:
 * 1. The `write()` callback must return **before** `uploadStream` finishes so the remote push
 *    handler can continue feeding chunks to the PassThrough stream in the same WebSocket batch
 *    (avoids deadlock — see `streamAsset` in the remote push handler).
 * 2. `uploadStream` is only called **after** the PassThrough has been fully drained (all chunks
 *    received and the stream ended). This gives the upload provider a pre-filled synchronous
 *    Readable rather than a lazy async wrapper, which avoids `Buffer.from(undefined)` crashes
 *    in upload providers that call `stream.read()` before any data has been buffered.
 *    A provider without `uploadStream` gets the same chunks as a buffer through `upload`, at the
 *    same point.
 */
export function createAssetsDestinationWritable(
  options: CreateAssetsDestinationWritableOptions
): Writable {
  const {
    strapi,
    transaction,
    resolveUploadFileId,
    restoreMediaEntitiesContent,
    removeAssetsBackup,
  } = options;

  let pendingUploads = 0;

  return new Writable({
    objectMode: true,
    async final(next) {
      while (pendingUploads > 0) {
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      }
      await removeAssetsBackup();
      next();
    },
    write(chunk: IAsset, _encoding, callback) {
      const provider = getUploadProviderName(
        strapi,
        strapi.config.get<{ provider: string }>('plugin::upload').provider
      );

      const fileId = resolveUploadFileId(chunk.metadata);
      if (!fileId) {
        callback(new Error(`File ID not found for ID: ${chunk.metadata.id}`));
        return;
      }

      if (!transaction) {
        callback(new Error('Transaction not available for asset upload'));
        return;
      }

      // Accumulate all binary chunks from the PassThrough as they arrive (flowing mode).
      // uploadStream is only started once the stream ends — see constraint (2) above.
      const bufferedChunks: Buffer[] = [];
      chunk.stream.on('data', (c: Buffer) => bufferedChunks.push(c));

      pendingUploads += 1;

      chunk.stream.once('end', () => {
        const uploadProvider = strapi.plugin('upload').provider;
        // A provider can implement only `upload`, which reads a buffer (same fallback as the
        // upload plugin).
        const canUploadStream = typeof uploadProvider.uploadStream === 'function';

        // Build uploadData here so the stream is fully populated before the provider reads it.
        // The source's `provider_metadata` describes the asset where the source stored it, so it is
        // left out: the destination row gets what the destination provider sets, or none, as a
        // replace or delete reads it to find the asset.
        const { provider_metadata: _sourceProviderMetadata, ...metadata } = chunk.metadata;
        const uploadData: typeof metadata & { provider_metadata?: Record<string, unknown> } = {
          ...metadata,
          ...(canUploadStream
            ? { stream: Readable.from(bufferedChunks) }
            : { buffer: Buffer.concat(bufferedChunks) }),
          ...(chunk.buffer != null ? { buffer: chunk.buffer } : {}),
        };

        transaction
          .attach(async () => {
            try {
              if (canUploadStream) {
                await uploadProvider.uploadStream(uploadData);
              } else {
                await uploadProvider.upload(uploadData);
              }

              if (!restoreMediaEntitiesContent) {
                return;
              }

              if (uploadData?.type) {
                const entry: IFile = await strapi.db.query('plugin::upload.file').findOne({
                  where: { id: fileId },
                });
                if (!entry) {
                  throw new Error('file not found');
                }
                const specificFormat = entry?.formats?.[uploadData.type];
                if (specificFormat) {
                  specificFormat.url = uploadData.url;
                  if (uploadData.provider_metadata) {
                    specificFormat.provider_metadata = uploadData.provider_metadata;
                  } else {
                    delete specificFormat.provider_metadata;
                  }
                }
                await strapi.db.query('plugin::upload.file').update({
                  where: { id: entry.id },
                  data: {
                    formats: entry.formats,
                    provider,
                  },
                });
                return;
              }

              const entry: IFile = await strapi.db.query('plugin::upload.file').findOne({
                where: { id: fileId },
              });
              if (!entry) {
                throw new Error('file not found');
              }
              entry.url = uploadData.url;
              await strapi.db.query('plugin::upload.file').update({
                where: { id: entry.id },
                data: {
                  url: entry.url,
                  provider,
                  provider_metadata: uploadData.provider_metadata ?? null,
                },
              });
            } catch (error) {
              throw new Error(`Error while uploading asset ${chunk.filename} ${error}`);
            }
          })
          .finally(() => {
            pendingUploads -= 1;
          })
          .catch((error: unknown) => {
            const err = error instanceof Error ? error : new Error(String(error));
            process.nextTick(() => {
              this.destroy(err);
            });
          });
      });

      chunk.stream.once('error', (err) => {
        pendingUploads -= 1;
        process.nextTick(() => this.destroy(err));
      });

      callback();
    },
  });
}
