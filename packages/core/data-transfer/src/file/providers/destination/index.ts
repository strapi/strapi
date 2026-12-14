import path from 'path';
import zlib from 'zlib';
import { Readable, Writable } from 'stream';
import { pipeline } from 'stream/promises';
import { rm, createWriteStream } from 'fs-extra';
import tar from 'tar-stream';

import { createEncryptionCipher } from '../../../utils/encryption';
import { errorFromUnknown } from '../../../utils/unknown-error';
import { loadStreamDeps } from '../../../utils/esm-deps';
import { createJsonlWriteStream } from '../../../utils/jsonl-write-stream';
import type {
  IAsset,
  IDestinationProvider,
  IDestinationProviderTransferResults,
  IMetadata,
  ProviderType,
  Stream,
} from '../../../types';
import type { IDiagnosticReporter } from '../../../utils/diagnostic';
import { createFilePathFactory, createTarEntryStream } from './utils';
import { ProviderTransferError } from '../../../errors/providers';

export interface ILocalFileDestinationProviderOptions {
  encryption: {
    enabled: boolean; // if the file should be encrypted
    key?: string; // the key to use when encryption.enabled is true
  };

  compression: {
    enabled: boolean; // if the file should be compressed with gzip
  };

  file: {
    path: string; // the filename to create
    maxSize?: number; // the max size of a single backup file
    maxSizeJsonl?: number; // the max size in bytes of each jsonl file before creating the next file; a larger single line fails the stage
  };
}

export interface ILocalFileDestinationProviderTransferResults extends IDestinationProviderTransferResults {
  file?: {
    path?: string;
  };
}

export const createLocalFileDestinationProvider = (
  options: ILocalFileDestinationProviderOptions
) => {
  return new LocalFileDestinationProvider(options);
};

class LocalFileDestinationProvider implements IDestinationProvider {
  name = 'destination::local-file';

  type: ProviderType = 'destination';

  options: ILocalFileDestinationProviderOptions;

  results: ILocalFileDestinationProviderTransferResults = {};

  #providersMetadata: { source?: IMetadata; destination?: IMetadata } = {};

  #archive: { stream?: tar.Pack; pipeline?: Stream } = {};

  #archiveReady: Promise<void> = Promise.resolve();

  #archiveError?: Error;

  #outStream?: Writable;

  #archiveOpened = false;

  // Set by bootstrap(). Records the error and destroys every archive stream.
  #failArchive?: (error: Error) => void;

  #diagnostics?: IDiagnosticReporter;

  #closed = false;

  constructor(options: ILocalFileDestinationProviderOptions) {
    this.options = options;
  }

  #reportInfo(message: string) {
    this.#diagnostics?.report({
      details: {
        createdAt: new Date(),
        message,
        origin: 'file-destination-provider',
      },
      kind: 'info',
    });
  }

  get #archivePath() {
    const { encryption, compression, file } = this.options;

    let filePath = `${file.path}.tar`;

    if (compression.enabled) {
      filePath += '.gz';
    }

    if (encryption.enabled) {
      filePath += '.enc';
    }

    return filePath;
  }

  setMetadata(target: ProviderType, metadata: IMetadata): IDestinationProvider {
    this.#providersMetadata[target] = metadata;

    return this;
  }

  createGzip(): zlib.Gzip {
    this.#reportInfo('creating gzip');
    return zlib.createGzip();
  }

  bootstrap(diagnostics: IDiagnosticReporter): void | Promise<void> {
    this.#diagnostics = diagnostics;
    this.#closed = false;
    const { compression, encryption } = this.options;

    if (encryption.enabled && !encryption.key) {
      throw new Error("Can't encrypt without a key");
    }

    this.#archiveError = undefined;
    this.#archiveOpened = false;
    this.#outStream = undefined;
    this.#archive.stream = tar.pack();

    const outStream = createWriteStream(this.#archivePath);
    this.#outStream = outStream;
    outStream.once('open', () => {
      this.#archiveOpened = true;
    });

    const archiveStream = this.#archive.stream;
    const archiveTransforms: Stream[] = [];

    if (compression.enabled) {
      archiveTransforms.push(this.createGzip());
    }

    if (encryption.enabled && encryption.key) {
      archiveTransforms.push(createEncryptionCipher(encryption.key));
    }

    // Record the failure and destroy all archive streams. Throwing from an error listener
    // crashes the process, and close() never sees the error.
    const failArchive = (error: Error) => {
      if (!this.#archiveError) {
        this.#archiveError = error;
      }

      const cause = this.#archiveError;
      if (this.#archive.pipeline && !this.#archive.pipeline.destroyed) {
        this.#archive.pipeline.destroy(cause);
      }
      if (!archiveStream.destroyed) {
        archiveStream.destroy(cause);
      }
      for (const transform of archiveTransforms) {
        if (transform && 'destroyed' in transform && !transform.destroyed) {
          transform.destroy();
        }
      }
      if (!outStream.destroyed) {
        outStream.destroy();
      }
    };
    this.#failArchive = failArchive;

    archiveStream.on('error', (err: unknown) => {
      failArchive(errorFromUnknown(err));
    });
    for (const transform of archiveTransforms) {
      if (transform && 'on' in transform) {
        transform.on('error', (err: unknown) => {
          failArchive(errorFromUnknown(err));
        });
      }
    }
    outStream.on('error', (err: NodeJS.ErrnoException) => {
      const error =
        err.code === 'ENOSPC'
          ? new ProviderTransferError("Your server doesn't have space to proceed with the import.")
          : err;
      failArchive(error);
    });

    this.#archiveReady = loadStreamDeps()
      .then(({ chain }) => {
        if (this.#archiveError) {
          return;
        }
        const archivePipeline = chain([archiveStream, ...archiveTransforms, outStream]);
        this.#archive.pipeline = archivePipeline;
        archivePipeline.on('error', (error: unknown) => {
          failArchive(errorFromUnknown(error));
        });
      })
      .catch((error: unknown) => {
        failArchive(errorFromUnknown(error));
      });

    this.results.file = { path: this.#archivePath };
  }

  #getArchiveError(): Error | undefined {
    return this.#archiveError;
  }

  async #waitForOutStreamClose(): Promise<void> {
    const outStream = this.#outStream;
    if (!outStream || outStream.closed) {
      return;
    }

    await new Promise<void>((resolve) => {
      outStream.once('close', () => resolve());
    });
  }

  async #removeOpenedArchive(): Promise<void> {
    if (!this.#archiveOpened) {
      return;
    }

    await this.#waitForOutStreamClose();
    await rm(this.#archivePath, { force: true });
  }

  async close() {
    if (this.#closed) {
      return;
    }

    this.#closed = true;

    try {
      await this.#archiveReady;
      const initialError = this.#getArchiveError();
      if (initialError) {
        throw initialError;
      }

      const { stream, pipeline: archivePipeline } = this.#archive;

      if (!stream) {
        return;
      }

      try {
        await this.#writeMetadata();
        stream.finalize();
      } catch (error) {
        // Errors that did not come through failArchive() leave the streams open, and the
        // wait for outStream to close below would never finish. Tear them down first.
        const cause = this.#getArchiveError() ?? errorFromUnknown(error);
        this.#failArchive?.(cause);
        throw this.#getArchiveError() ?? cause;
      }

      const metadataError = this.#getArchiveError();
      if (metadataError) {
        throw metadataError;
      }

      if (archivePipeline && !archivePipeline.closed && !archivePipeline.destroyed) {
        await new Promise<void>((resolve, reject) => {
          const onClose = () => {
            archivePipeline.off('error', onError);
            resolve();
          };
          const onError = (error: Error) => {
            archivePipeline.off('close', onClose);
            reject(this.#getArchiveError() ?? error);
          };
          archivePipeline.once('close', onClose);
          archivePipeline.once('error', onError);
        });
      }

      const archiveError = this.#getArchiveError();
      if (archiveError) {
        throw archiveError;
      }
    } catch (error) {
      await this.#removeOpenedArchive();
      throw error;
    }
  }

  async rollback(): Promise<void> {
    this.#reportInfo('rolling back');
    try {
      await this.close();
    } finally {
      await this.#removeOpenedArchive();
    }
  }

  getMetadata() {
    return null;
  }

  async #writeMetadata(): Promise<void> {
    this.#reportInfo('writing metadata');
    const metadata = this.#providersMetadata.source;

    if (metadata) {
      const outStream = this.#getMetadataStream();
      const data = JSON.stringify(metadata, null, 2);

      await pipeline(Readable.from([data]), outStream);
    }
  }

  #getMetadataStream() {
    const { stream } = this.#archive;

    if (!stream) {
      throw new Error('Archive stream is unavailable');
    }

    return createTarEntryStream(
      stream,
      () => 'metadata.json',
      undefined,
      () => this.#archiveError
    );
  }

  createSchemasWriteStream(): Writable {
    return this.#createJsonlWriteStream('schemas');
  }

  createEntitiesWriteStream(): Writable {
    return this.#createJsonlWriteStream('entities');
  }

  createLinksWriteStream(): Writable {
    return this.#createJsonlWriteStream('links');
  }

  createConfigurationWriteStream(): Writable {
    return this.#createJsonlWriteStream('configuration');
  }

  #createJsonlWriteStream(stage: string): Writable {
    if (!this.#archive.stream) {
      throw new Error('Archive stream is unavailable');
    }

    this.#reportInfo(`creating ${stage} write stream`);
    const filePathFactory = createFilePathFactory(stage);
    const entryStream = createTarEntryStream(
      this.#archive.stream,
      filePathFactory,
      this.options.file.maxSizeJsonl,
      () => this.#archiveError
    );

    return createJsonlWriteStream(entryStream);
  }

  createAssetsWriteStream(): Writable {
    const { stream: archiveStream } = this.#archive;

    if (!archiveStream) {
      throw new Error('Archive stream is unavailable');
    }

    const getArchiveError = () => this.#archiveError;

    this.#reportInfo('creating assets write stream');
    return new Writable({
      objectMode: true,
      write(data: IAsset, _encoding, callback) {
        const existingError = getArchiveError();
        if (existingError) {
          callback(existingError);
          return;
        }

        // always write tar files with posix paths so we have a standard format for paths regardless of system
        const entryPath = path.posix.join('assets', 'uploads', data.filename);

        const entryMetadataPath = path.posix.join('assets', 'metadata', `${data.filename}.json`);
        const stringifiedMetadata = JSON.stringify(data.metadata);
        archiveStream.entry(
          {
            name: entryMetadataPath,
            size: stringifiedMetadata.length,
          },
          stringifiedMetadata
        );

        const entry = archiveStream.entry({
          name: entryPath,
          size: data.stats.size,
        });

        if (!entry) {
          callback(
            getArchiveError() ?? new Error(`Failed to created an asset tar entry for ${entryPath}`)
          );
          return;
        }

        data.stream.pipe(entry);

        // A failed archive destroys the entry without an 'error' event, so 'close' must settle too.
        // Only the first outcome counts.
        let settled = false;
        const settle = (error?: Error | null) => {
          if (settled) {
            return;
          }
          settled = true;
          callback(error);
        };

        entry
          .on('finish', () => {
            settle(null);
          })
          .on('error', (error) => {
            settle(getArchiveError() ?? error);
          })
          .on('close', () => {
            settle(
              getArchiveError() ?? new Error(`Archive closed before ${entryPath} was written`)
            );
          });
      },
    });
  }
}
