import type { Duplex } from 'stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';

import zip from 'zlib';
import path from 'path';
import { PassThrough, Readable } from 'stream';
import { finished } from 'stream/promises';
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
    } catch (error) {
      const cause = errorFromUnknown(error);

      // Report the real cause (tar parse error, missing entry, wrong key, ...) to the
      // diagnostic log. The user-facing error below intentionally stays generic.
      this.#diagnostics?.report({
        kind: 'error',
        details: {
          createdAt: new Date(),
          name: cause.name,
          severity: 'fatal',
          message: `Failed to read the Strapi data file '${filePath}': ${cause.message}`,
          error: cause,
        },
      });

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

    const archiveEntries = entries(inStream, {
      filter(entryPath: string, entry: ReadEntry) {
        if (entry.type !== 'File') {
          return false;
        }
        return (
          isFilePathInDirname('assets/uploads', entryPath) ||
          isFilePathInDirname('assets/metadata', entryPath)
        );
      },
    });

    for await (const entry of archiveEntries) {
      const normalizedPath = unknownPathToPosix(entry.path);
      const filename = path.basename(normalizedPath);

      try {
        if (isFilePathInDirname('assets/uploads', normalizedPath)) {
          uploads.add(filename);
          await entry.bytes();
        } else {
          const content = Buffer.from(await entry.bytes());
          if (filename.endsWith('.json')) {
            const assetFilename = filename.slice(0, -'.json'.length);
            sidecars.set(assetFilename, content);
          }
        }
      } catch (error) {
        const reason = errorMessageFromUnknown(error);
        throw new ProviderValidationError(
          `Asset metadata preflight failed for "${filename}": ${reason}`,
          { error }
        );
      }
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

    const archiveEntries = entries(inStream, {
      // find only files in the assets/uploads folder
      filter(entryPath: string, entry: ReadEntry) {
        return entry.type === 'File' && isFilePathInDirname('assets/uploads', entryPath);
      },
    });

    for await (const entry of archiveEntries) {
      const { path: filePath, size = 0 } = entry;
      const normalizedPath = unknownPathToPosix(filePath);
      const file = path.basename(normalizedPath);
      const metadata =
        assetMetadata?.get(file) ??
        (await loadAssetMetadata(`assets/metadata/${file}.json`).catch(() => {
          throw new Error(`Failed to read metadata for ${file}`);
        }));

      const bodyStream = Readable.fromWeb(entry.body as WebReadableStream);
      const asset: IAsset = {
        metadata,
        filename: file,
        filepath: normalizedPath,
        stats: { size },
        stream: bodyStream,
      };

      // The body of an entry must be fully consumed before reading the next one: tar skips
      // whatever is left of it when the iterator moves on.
      const bodyFinished = finished(bodyStream);

      try {
        await write(outStream, asset);
        await bodyFinished;
      } catch (error) {
        bodyStream.destroy();
        await bodyFinished.catch(() => {});
        throw error;
      }
    }

    outStream.end();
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

    return chain(streams);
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

    const archiveEntries = entries(inStream, {
      filter(entryPath: string, entry: ReadEntry) {
        return entry.type === 'File' && isFilePathInDirname(directory, entryPath);
      },
    });

    for await (const entry of archiveEntries) {
      const transforms = [
        // JSONL parser to read the data chunks one by one (line by line)
        parser(),
        // The JSONL parser returns each line as key/value
        (line: { key: string; value: object }) => line.value,
      ];

      const stream = chain(transforms);
      const bodyStream = Readable.fromWeb(entry.body as WebReadableStream);
      bodyStream.on('error', (error) => stream.destroy(error));
      bodyStream.pipe(stream);

      try {
        for await (const chunk of stream) {
          await write(outStream, chunk);
        }
      } catch (e: unknown) {
        bodyStream.destroy();
        stream.destroy();

        throw new ProviderTransferError(
          `Error parsing backup files from backup file ${entry.path}: ${errorMessageFromUnknown(e)}`,
          {
            details: {
              error: e,
            },
          }
        );
      }
    }

    outStream.end();
  }

  // For collecting an entire JSON file then parsing it, not for streaming JSONL
  async #parseJSONFile<T extends object>(fileStream: Readable, filePath: string): Promise<T> {
    const archiveEntries = entries(fileStream, {
      /**
       * Filter the parsed entries to only keep the one that matches the given filepath
       */
      filter(entryPath: string, entry: ReadEntry) {
        return entry.type === 'File' && isPathEquivalent(entryPath, filePath);
      },
    });

    const entry = await archiveEntries.next();

    // If there is no matching entry, then the file doesn't exist
    if (entry.done) {
      throw new Error(`File "${filePath}" not found`);
    }

    try {
      // Read the whole body, then parse it as JSON
      return JSON.parse(await entry.value.text());
    } finally {
      // Stop reading the archive once the file has been found
      await archiveEntries.return?.();
    }
  }
}
