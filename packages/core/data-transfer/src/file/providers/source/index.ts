import type { Duplex } from 'stream';
import type { ReadableStream as WebReadableStream } from 'stream/web';

import zip from 'zlib';
import path from 'path';
import { PassThrough, Readable } from 'stream';
import fs from 'fs-extra';
import { entries, type ReadEntry } from 'tar';
import { isEmpty, keyBy } from 'lodash';
import type { Struct } from '@strapi/types';

import type {
  IAsset,
  IMetadata,
  ISourceProvider,
  ProviderType,
  IFile,
  TransferStage,
} from '../../../types';
import type { IDiagnosticReporter } from '../../../utils/diagnostic';

import * as utils from '../../../utils';
import { write } from '../../../utils/writable-async-write';
import { loadStreamDeps } from '../../../utils/esm-deps';
import { errorFromUnknown, errorMessageFromUnknown } from '../../../utils/unknown-error';
import {
  ProviderInitializationError,
  ProviderTransferError,
  ProviderValidationError,
} from '../../../errors/providers';
import {
  isFilePathInDirname,
  isPathEquivalent,
  unknownPathToPosix,
  validateAssetMetadata,
} from './utils';

type StreamItemArray = Array<Readable | Duplex>;

/**
 * Constant for the metadata file path
 */
const METADATA_FILE_PATH = 'metadata.json';

/**
 * Iterate over the regular files of a tar archive whose path matches `matchPath`.
 *
 * tar reads its input only when the next entry or more of a body is asked for, so the
 * consumer controls the pace (backpressure). The body of an entry must be read before the
 * next entry is asked for: tar skips the rest of it when the iterator moves on. Leaving the
 * loop early (break, return, throw) stops the reader and destroys `inStream`.
 */
const readArchiveFiles = (inStream: Readable, matchPath: (entryPath: string) => boolean) =>
  entries(inStream, {
    filter: (entryPath, entry) => entry.type === 'File' && matchPath(entryPath),
  });

/**
 * Read the whole body of an entry into a Buffer.
 */
const readEntryBuffer = async (entry: ReadEntry): Promise<Buffer> => {
  // `bytes()` returns a copy, so the Buffer does not keep a view into the tar input.
  const bytes = await entry.bytes();
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
};

/**
 * Expose the body of an entry as a Node.js stream.
 */
const entryBodyToNodeStream = (entry: ReadEntry): Readable =>
  Readable.fromWeb(entry.body as WebReadableStream<Uint8Array>);

/**
 * Resolve when `stream` has been read to the end or destroyed by its consumer. If `outStream`
 * closes first (the transfer was aborted), `stream` is destroyed so nothing waits on it.
 */
const waitForStreamConsumed = (stream: Readable, outStream: PassThrough) =>
  new Promise<void>((resolve) => {
    if (stream.readableEnded || stream.destroyed) {
      resolve();
      return;
    }

    if (outStream.destroyed) {
      stream.destroy();
      resolve();
      return;
    }

    const done = () => {
      stream.off('end', done);
      stream.off('close', done);
      outStream.off('close', onOutStreamClose);
      resolve();
    };
    const onOutStreamClose = () => {
      stream.destroy();
      done();
    };

    stream.once('end', done);
    stream.once('close', done);
    outStream.once('close', onOutStreamClose);
  });

/**
 * Provider options
 */
export interface ILocalFileSourceProviderOptions {
  file: {
    path: string; // the file to load
  };

  encryption: {
    enabled: boolean; // if the file is encrypted (and should be decrypted)
    key?: string; // the key to decrypt the file
  };

  compression: {
    enabled: boolean; // if the file is compressed (and should be decompressed)
  };
}

export const createLocalFileSourceProvider = (options: ILocalFileSourceProviderOptions) => {
  return new LocalFileSourceProvider(options);
};

class LocalFileSourceProvider implements ISourceProvider {
  type: ProviderType = 'source';

  name = 'source::local-file';

  options: ILocalFileSourceProviderOptions;

  #metadata?: IMetadata;

  #assetMetadata?: Map<string, IFile>;

  #diagnostics?: IDiagnosticReporter;

  constructor(options: ILocalFileSourceProviderOptions) {
    this.options = options;

    const { encryption } = this.options;

    if (encryption.enabled && encryption.key === undefined) {
      throw new Error('Missing encryption key');
    }
  }

  #reportInfo(message: string) {
    this.#diagnostics?.report({
      details: {
        createdAt: new Date(),
        message,
        origin: 'file-source-provider',
      },
      kind: 'info',
    });
  }

  /**
   * Pre flight checks regarding the provided options, making sure that the file can be opened (decrypted, decompressed), etc.
   */
  async bootstrap(diagnostics: IDiagnosticReporter) {
    this.#diagnostics = diagnostics;
    const { path: filePath } = this.options.file;

    // The catch below maps every failure to a bad file or key. Load the stream
    // packages first so a missing dependency keeps its own message and stack.
    await loadStreamDeps();

    try {
      // Read the metadata to ensure the file can be parsed
      await this.#loadMetadata();
      // TODO: we might also need to read the schema.jsonl files & implements a custom stream-check
    } catch {
      if (this.options?.encryption?.enabled) {
        throw new ProviderInitializationError(
          `Key is incorrect or the file '${filePath}' is not a valid Strapi data file.`
        );
      }
      throw new ProviderInitializationError(`File '${filePath}' is not a valid Strapi data file.`);
    }

    if (!this.#metadata) {
      throw new ProviderInitializationError('Could not load metadata from Strapi data file.');
    }
  }

  async #loadMetadata() {
    const backupStream = await this.#getBackupStream();
    this.#metadata = await this.#parseJSONFile<IMetadata>(backupStream, METADATA_FILE_PATH);
  }

  async #loadAssetMetadata(sidecarPath: string) {
    const backupStream = await this.#getBackupStream();
    const filename = path.posix.basename(sidecarPath).replace(/\.json$/, '');
    return validateAssetMetadata(
      await this.#parseJSONFile<IFile>(backupStream, sidecarPath),
      filename
    );
  }

  async getMetadata() {
    this.#reportInfo('getting metadata');
    if (!this.#metadata) {
      await this.#loadMetadata();
    }

    return this.#metadata ?? null;
  }

  async getSchemas() {
    this.#reportInfo('getting schemas');
    const schemaCollection = await utils.stream.collect<Struct.Schema>(
      this.createSchemasReadStream()
    );

    if (isEmpty(schemaCollection)) {
      throw new ProviderInitializationError('Could not load schemas from Strapi data file.');
    }

    // Group schema by UID
    const schemas = keyBy(schemaCollection, 'uid');

    // Transform to valid JSON
    return utils.schema.schemasToValidJSON(schemas);
  }

  async validateStage(stage: TransferStage) {
    if (stage !== 'assets') {
      return;
    }

    const uploads = new Set<string>();
    const sidecars = new Map<string, Buffer>();
    const inStream = await this.#getBackupStream();

    let validationError: Error | undefined;

    try {
      const archiveFiles = readArchiveFiles(
        inStream,
        (filePath) =>
          isFilePathInDirname('assets/uploads', filePath) ||
          isFilePathInDirname('assets/metadata', filePath)
      );

      for await (const entry of archiveFiles) {
        const normalizedPath = unknownPathToPosix(entry.path);
        const filename = path.basename(normalizedPath);

        if (isFilePathInDirname('assets/uploads', normalizedPath)) {
          // Only the name of an upload is needed: tar skips its body on the next iteration.
          uploads.add(filename);
          continue;
        }

        try {
          const content = await readEntryBuffer(entry);
          if (filename.endsWith('.json')) {
            const assetFilename = filename.slice(0, -'.json'.length);
            sidecars.set(assetFilename, content);
          }
        } catch (error) {
          const reason = errorMessageFromUnknown(error);
          validationError = new ProviderValidationError(
            `Asset metadata preflight failed for "${filename}": ${reason}`,
            { error }
          );
        }
      }
    } catch (error) {
      validationError ||= errorFromUnknown(error);
    }

    if (validationError) {
      throw validationError;
    }

    const missingSidecars = [...uploads].filter((filename) => !sidecars.has(filename)).sort();
    if (missingSidecars.length > 0) {
      throw new ProviderValidationError(
        `Asset metadata preflight failed: missing sidecar metadata for ${missingSidecars
          .map((filename) => `"${filename}"`)
          .join(', ')}. The destination was not modified; re-export and try again.`
      );
    }

    const metadata = new Map<string, IFile>();
    for (const filename of uploads) {
      try {
        metadata.set(
          filename,
          validateAssetMetadata(JSON.parse(sidecars.get(filename)!.toString()), filename)
        );
      } catch (error) {
        const reason = errorMessageFromUnknown(error);
        throw new ProviderValidationError(
          `Asset metadata preflight failed for "${filename}.json": ${reason}. The destination was not modified; re-export and try again.`,
          { error }
        );
      }
    }

    this.#assetMetadata = metadata;
  }

  createEntitiesReadStream(): Readable {
    this.#reportInfo('creating entities read stream');
    return this.#streamJsonlDirectory('entities');
  }

  createSchemasReadStream(): Readable {
    this.#reportInfo('creating schemas read stream');
    return this.#streamJsonlDirectory('schemas');
  }

  createLinksReadStream(): Readable {
    this.#reportInfo('creating links read stream');
    return this.#streamJsonlDirectory('links');
  }

  createConfigurationReadStream(): Readable {
    this.#reportInfo('creating configuration read stream');
    // NOTE: TBD
    return this.#streamJsonlDirectory('configuration');
  }

  createAssetsReadStream(): Readable {
    const outStream = new PassThrough({ objectMode: true });
    this.#reportInfo('creating assets read stream');
    this.#pipeAssets(outStream).catch((error: unknown) => {
      if (!outStream.destroyed) {
        outStream.destroy(errorFromUnknown(error));
      }
    });
    return outStream;
  }

  async #pipeAssets(outStream: PassThrough): Promise<void> {
    const inStream = await this.#getBackupStream();
    const loadAssetMetadata = this.#loadAssetMetadata.bind(this);
    const assetMetadata = this.#assetMetadata;

    // find only files in the assets/uploads folder
    const archiveFiles = readArchiveFiles(inStream, (filePath) =>
      isFilePathInDirname('assets/uploads', filePath)
    );

    for await (const entry of archiveFiles) {
      if (outStream.destroyed) {
        break;
      }

      const { path: filePath, size } = entry;
      const normalizedPath = unknownPathToPosix(filePath);
      const file = path.basename(normalizedPath);
      const metadata =
        assetMetadata?.get(file) ??
        (await loadAssetMetadata(`assets/metadata/${file}.json`).catch(() => {
          throw new Error(`Failed to read metadata for ${file}`);
        }));
      const stream = entryBodyToNodeStream(entry);
      const asset: IAsset = {
        metadata,
        filename: file,
        filepath: normalizedPath,
        stats: { size },
        stream,
      };
      await write(outStream, asset);
      // tar skips the rest of a body when the iterator moves on: wait for the destination to
      // read (or drop) this asset before asking for the next entry.
      await waitForStreamConsumed(stream, outStream);
    }

    if (!outStream.destroyed) {
      outStream.end();
    }
  }

  async #getBackupStream() {
    const { chain } = await loadStreamDeps();
    const { file, encryption, compression } = this.options;

    const streams: StreamItemArray = [];

    try {
      streams.push(fs.createReadStream(file.path));
    } catch {
      throw new Error(`Could not read backup file path provided at "${this.options.file.path}"`);
    }

    if (encryption.enabled && encryption.key) {
      streams.push(utils.encryption.createDecryptionCipher(encryption.key));
    }

    if (compression.enabled) {
      streams.push(zip.createGunzip());
    }

    const backupStream = chain(streams);

    // tar destroys its input when a reader stops before the end of the archive (for example
    // once metadata.json is found). Destroying the chain does not destroy the streams in it,
    // so do it here to close the backup file.
    backupStream.once('close', () => {
      for (const stream of streams) {
        if (!stream.destroyed) {
          stream.destroy();
        }
      }
    });

    return backupStream;
  }

  // `directory` must be posix formatted path
  #streamJsonlDirectory(directory: string): Readable {
    const outStream = new PassThrough({ objectMode: true });
    this.#pipeJsonlDirectory(outStream, directory).catch((error: unknown) => {
      if (!outStream.destroyed) {
        outStream.destroy(errorFromUnknown(error));
      }
    });
    return outStream;
  }

  async #pipeJsonlDirectory(outStream: PassThrough, directory: string): Promise<void> {
    const { chain, parser } = await loadStreamDeps();
    const inStream = await this.#getBackupStream();

    const archiveFiles = readArchiveFiles(inStream, (filePath) =>
      isFilePathInDirname(directory, filePath)
    );

    for await (const entry of archiveFiles) {
      if (outStream.destroyed) {
        break;
      }

      const transforms = [
        // JSONL parser to read the data chunks one by one (line by line)
        parser(),
        // The JSONL parser returns each line as key/value
        (line: { key: string; value: object }) => line.value,
      ];

      const stream = chain(transforms);
      const body = entryBodyToNodeStream(entry);
      body.once('error', (error) => stream.destroy(error));
      body.pipe(stream);

      try {
        for await (const chunk of stream) {
          await write(outStream, chunk);
        }
      } catch (e: unknown) {
        outStream.destroy(
          new ProviderTransferError(
            `Error parsing backup files from backup file ${entry.path}: ${errorMessageFromUnknown(e)}`,
            {
              details: {
                error: e,
              },
            }
          )
        );
        break;
      }
    }

    if (!outStream.destroyed) {
      outStream.end();
    }
  }

  // For collecting an entire JSON file then parsing it, not for streaming JSONL
  async #parseJSONFile<T extends object>(fileStream: Readable, filePath: string): Promise<T> {
    // Only keep the entry that matches the given filepath
    const archiveFiles = readArchiveFiles(fileStream, (entryPath) =>
      isPathEquivalent(entryPath, filePath)
    );

    try {
      const { value: entry, done } = await archiveFiles.next();

      if (done) {
        // We've parsed all the archive entries, so the file doesn't exist
        throw new Error(`File "${filePath}" not found`);
      }

      const content = await readEntryBuffer(entry);
      return JSON.parse(content.toString());
    } finally {
      // Stop reading the archive after the first match
      await archiveFiles.return?.();
    }
  }
}
