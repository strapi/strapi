import path from 'path';
import zlib from 'zlib';
import { Readable, Writable } from 'stream';
import { pipeline } from 'stream/promises';
import { rm, createWriteStream } from 'fs-extra';
import tar from 'tar-stream';

import { createEncryptionCipher } from '../../../utils/encryption';
import { errorFromUnknown } from '../../../utils/unknown-error';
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

export interface ILocalFileDestinationProviderTransferResults
  extends IDestinationProviderTransferResults {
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

  #archiveStream?: tar.Pack;

  #archiveDone: Promise<void> = Promise.resolve();

  #archiveError?: Error;

  #archiveOpened = false;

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

    const archiveStream = tar.pack();
    this.#archiveStream = archiveStream;

    const outStream = createWriteStream(this.#archivePath);
    outStream.once('open', () => {
      this.#archiveOpened = true;
    });

    const archiveTransforms: Stream[] = [];

    if (compression.enabled) {
      archiveTransforms.push(this.createGzip());
    }

    if (encryption.enabled && encryption.key) {
      archiveTransforms.push(createEncryptionCipher(encryption.key));
    }

    const recordArchiveError = (error: unknown) => {
      if (!this.#archiveError) {
        const err = errorFromUnknown(error) as NodeJS.ErrnoException;
        this.#archiveError =
          err.code === 'ENOSPC'
            ? new ProviderTransferError(
                "Your server doesn't have space to proceed with the import."
              )
            : err;
      }
    };

    const archiveStreams: Stream[] = [archiveStream, ...archiveTransforms, outStream].filter(
      Boolean
    );
    // Registered before pipeline() so #archiveError is set before pipeline destroys sibling streams.
    for (const stream of archiveStreams) {
      stream.once('error', recordArchiveError);
    }

    // pipeline() destroys every stream in the chain on error and resolves only after outStream closes.
    this.#archiveDone = pipeline(archiveStreams).catch(recordArchiveError);

    this.results.file = { path: this.#archivePath };
  }

  #getArchiveError(): Error | undefined {
    return this.#archiveError;
  }

  async #removeOpenedArchive(): Promise<void> {
    if (!this.#archiveOpened) {
      return;
    }

    this.#archiveOpened = false;
    await rm(this.#archivePath, { force: true });
  }

  async close() {
    if (this.#closed) {
      return;
    }

    this.#closed = true;

    try {
      const initialError = this.#getArchiveError();
      if (initialError) {
        throw initialError;
      }

      const stream = this.#archiveStream;

      if (!stream) {
        return;
      }

      try {
        await this.#writeMetadata();
        stream.finalize();
      } catch (error) {
        // Tear down the archive stream so pipeline() destroys outStream and #archiveDone settles.
        const cause = this.#getArchiveError() ?? errorFromUnknown(error);
        if (!stream.destroyed) {
          stream.destroy(cause);
        }
        throw cause;
      }

      await this.#archiveDone;

      const archiveError = this.#getArchiveError();
      if (archiveError) {
        throw archiveError;
      }
    } catch (error) {
      await this.#archiveDone;
      await this.#removeOpenedArchive();
      throw this.#getArchiveError() ?? error;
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
    const stream = this.#archiveStream;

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
    if (!this.#archiveStream) {
      throw new Error('Archive stream is unavailable');
    }

    this.#reportInfo(`creating ${stage} write stream`);
    const filePathFactory = createFilePathFactory(stage);
    const entryStream = createTarEntryStream(
      this.#archiveStream,
      filePathFactory,
      this.options.file.maxSizeJsonl,
      () => this.#archiveError
    );

    return createJsonlWriteStream(entryStream);
  }

  createAssetsWriteStream(): Writable {
    const archiveStream = this.#archiveStream;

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
