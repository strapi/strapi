import path from 'path';
import { createWriteStream } from 'fs';
import { Writable, pipeline } from 'stream';
import fs from 'fs-extra';

import type {
  IAsset,
  IDestinationProvider,
  IDestinationProviderTransferResults,
  IMetadata,
  ProviderType,
} from '../../../types';
import type { IDiagnosticReporter } from '../../../utils/diagnostic';
import { createJsonlWriteStream } from '../../../utils/jsonl-write-stream';
import { createDirectoryJsonlWriter, createFilePathFactory } from './utils';
import { ProviderTransferError } from '../../../errors/providers';

export interface ILocalDirectoryDestinationProviderOptions {
  directory: {
    /** Output root: unpacked Strapi export layout (metadata.json, entities/, …) */
    path: string;
  };
  file: {
    maxSizeJsonl?: number;
  };
}

export interface ILocalDirectoryDestinationProviderTransferResults extends IDestinationProviderTransferResults {
  file?: {
    path?: string;
  };
}

export const createLocalDirectoryDestinationProvider = (
  options: ILocalDirectoryDestinationProviderOptions
) => {
  return new LocalDirectoryDestinationProvider(options);
};

class LocalDirectoryDestinationProvider implements IDestinationProvider {
  name = 'destination::local-directory';

  type: ProviderType = 'destination';

  options: ILocalDirectoryDestinationProviderOptions;

  results: ILocalDirectoryDestinationProviderTransferResults = {};

  #providersMetadata: { source?: IMetadata; destination?: IMetadata } = {};

  #rootResolved: string;

  #diagnostics?: IDiagnosticReporter;

  #rolledBack = false;

  #createdRoot = false;

  #createdPaths = new Set<string>();

  constructor(options: ILocalDirectoryDestinationProviderOptions) {
    this.options = options;
    this.#rootResolved = path.resolve(options.directory.path);
  }

  /**
   * Record `targetPath` and any missing parent directories under `#rootResolved`
   * before they are created on disk so `rollback()` removes only paths created
   * by this transfer.
   */
  #trackCreatedPath(targetPath: string): void {
    if (this.#createdRoot) {
      return;
    }

    let current = path.resolve(targetPath);
    const relative = path.relative(this.#rootResolved, current);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      return;
    }

    while (current !== this.#rootResolved) {
      if (this.#createdPaths.has(current) || fs.pathExistsSync(current)) {
        break;
      }
      this.#createdPaths.add(current);
      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
  }

  #reportInfo(message: string) {
    this.#diagnostics?.report({
      details: {
        createdAt: new Date(),
        message,
        origin: 'directory-destination-provider',
      },
      kind: 'info',
    });
  }

  setMetadata(target: ProviderType, metadata: IMetadata): IDestinationProvider {
    this.#providersMetadata[target] = metadata;
    return this;
  }

  async bootstrap(diagnostics: IDiagnosticReporter): Promise<void> {
    this.#diagnostics = diagnostics;
    this.#rolledBack = false;
    this.#createdPaths.clear();
    this.#createdRoot = !(await fs.pathExists(this.#rootResolved));
    this.#reportInfo('preparing directory export');
    await fs.mkdir(this.#rootResolved, { recursive: true });
    this.results.file = { path: this.#rootResolved };
  }

  async close() {
    if (this.#rolledBack) {
      return;
    }

    await this.#writeMetadata();
  }

  async rollback(): Promise<void> {
    this.#rolledBack = true;
    this.#reportInfo('rolling back');

    if (this.#createdRoot) {
      await fs.rm(this.#rootResolved, { recursive: true, force: true });
      return;
    }

    const createdPaths = [...this.#createdPaths].sort((a, b) => b.length - a.length);
    for (const targetPath of createdPaths) {
      await fs.rm(targetPath, { recursive: true, force: true });
    }
    this.#createdPaths.clear();
  }

  getMetadata() {
    return null;
  }

  async #writeMetadata(): Promise<void> {
    this.#reportInfo('writing metadata');
    const metadata = this.#providersMetadata.source;
    if (metadata) {
      const target = path.join(this.#rootResolved, 'metadata.json');
      this.#trackCreatedPath(target);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, JSON.stringify(metadata, null, 2), 'utf8');
    }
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
    this.#reportInfo(`creating ${stage} write stream`);
    const filePathFactory = createFilePathFactory(stage);
    const entryStream = createDirectoryJsonlWriter(
      this.#rootResolved,
      filePathFactory,
      this.options.file.maxSizeJsonl,
      (targetPath) => this.#trackCreatedPath(targetPath)
    );

    return createJsonlWriteStream(entryStream);
  }

  createAssetsWriteStream(): Writable {
    this.#reportInfo('creating assets write stream');
    const root = this.#rootResolved;
    const trackCreatedPath = (targetPath: string) => this.#trackCreatedPath(targetPath);

    return new Writable({
      objectMode: true,
      write(data: IAsset, _encoding, callback) {
        const { filename } = data;
        const entryPath = path.join(root, 'assets', 'uploads', filename);
        const entryMetadataPath = path.join(root, 'assets', 'metadata', `${filename}.json`);

        const assetWriteError = (cause: unknown) =>
          new ProviderTransferError(`Failed to write asset ${filename}`, {
            details: {
              error: cause instanceof Error ? cause : new Error(String(cause)),
            },
          });

        let fileStream: ReturnType<typeof createWriteStream>;

        try {
          trackCreatedPath(entryPath);
          trackCreatedPath(entryMetadataPath);
          fs.mkdirSync(path.dirname(entryPath), { recursive: true });
          fs.mkdirSync(path.dirname(entryMetadataPath), { recursive: true });
          fs.writeFileSync(entryMetadataPath, JSON.stringify(data.metadata), 'utf8');
          fileStream = createWriteStream(entryPath);
        } catch (error: unknown) {
          callback(assetWriteError(error));
          return;
        }

        pipeline(data.stream, fileStream, (err) => {
          if (err) {
            callback(assetWriteError(err));
            return;
          }
          callback(null);
        });
      },
    });
  }
}
