import path from 'path';
import os from 'os';
import { Readable, Writable } from 'stream';
import { pipeline } from 'stream/promises';
import fs from 'fs-extra';

import { createLocalFileDestinationProvider } from '..';
import { ProviderTransferError } from '../../../../errors/providers';
import * as esmDeps from '../../../../utils/esm-deps';

jest.mock('../../../../utils/esm-deps', () => {
  const actual = jest.requireActual('../../../../utils/esm-deps') as typeof esmDeps;
  return {
    ...actual,
    loadStreamDeps: jest.fn((...args: Parameters<typeof actual.loadStreamDeps>) =>
      actual.loadStreamDeps(...args)
    ),
  };
});

describe('Local file destination cleanup', () => {
  let tempDirectory: string;

  beforeEach(async () => {
    tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'dts-file-destination-'));
  });

  afterEach(async () => {
    await fs.remove(tempDirectory);
  });

  test('close is a no-op after rollback finalizes and removes the archive', async () => {
    const outputPath = path.join(tempDirectory, 'export');
    const archivePath = `${outputPath}.tar`;
    const provider = createLocalFileDestinationProvider({
      encryption: { enabled: false },
      compression: { enabled: false },
      file: { path: outputPath },
    });
    provider.setMetadata('source', {
      createdAt: new Date().toISOString(),
      strapi: { version: '5.0.0' },
    });

    await provider.bootstrap({ report: jest.fn() } as never);
    await provider.rollback();
    await provider.close();

    expect(await fs.pathExists(archivePath)).toBe(false);
  });

  test('a missing output directory fails close instead of crashing the process', async () => {
    const outputPath = path.join(tempDirectory, 'missing', 'export');
    const provider = createLocalFileDestinationProvider({
      encryption: { enabled: false },
      compression: { enabled: false },
      file: { path: outputPath },
    });

    const uncaught: Error[] = [];
    const onUncaught = (error: Error) => {
      uncaught.push(error);
    };
    process.on('uncaughtException', onUncaught);

    try {
      provider.bootstrap({ report: jest.fn() } as never);

      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      try {
        await expect(
          Promise.race([
            provider.close(),
            new Promise((_resolve, reject) => {
              timeoutId = setTimeout(() => reject(new Error('close hung')), 2000);
            }),
          ])
        ).rejects.toThrow(/ENOENT|no such file/i);
      } finally {
        if (timeoutId) {
          clearTimeout(timeoutId);
        }
      }
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });

  test('rollback does not delete a pre-existing read-only archive when open fails with EACCES', async () => {
    const outputPath = path.join(tempDirectory, 'protected');
    const archivePath = `${outputPath}.tar`;
    await fs.writeFile(archivePath, 'existing backup');
    await fs.chmod(archivePath, 0o444);

    const provider = createLocalFileDestinationProvider({
      encryption: { enabled: false },
      compression: { enabled: false },
      file: { path: outputPath },
    });

    try {
      provider.bootstrap({ report: jest.fn() } as never);
      await expect(provider.rollback()).rejects.toThrow(/EACCES|permission denied/i);
      expect(await fs.pathExists(archivePath)).toBe(true);
    } finally {
      if (await fs.pathExists(archivePath)) {
        await fs.chmod(archivePath, 0o644);
      }
    }
  });

  test('an output write error during close metadata flush fails close instead of crashing the process', async () => {
    const fakeOut = new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      },
    });
    const createWriteStreamSpy = jest
      .spyOn(fs, 'createWriteStream')
      .mockReturnValueOnce(fakeOut as unknown as fs.WriteStream);

    const provider = createLocalFileDestinationProvider({
      encryption: { enabled: false },
      compression: { enabled: false },
      file: { path: path.join(tempDirectory, 'export') },
    });

    const enospc = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    provider.setMetadata('source', {
      createdAt: new Date().toISOString(),
      strapi: { version: '5.0.0' },
      toJSON() {
        fakeOut.emit('error', enospc);
        return { createdAt: '2026-01-01T00:00:00.000Z', strapi: { version: '5.0.0' } };
      },
    } as never);

    const uncaught: Error[] = [];
    const onUncaught = (error: Error) => {
      uncaught.push(error);
    };
    process.on('uncaughtException', onUncaught);

    try {
      provider.bootstrap({ report: jest.fn() } as never);
      await expect(provider.close()).rejects.toThrow(ProviderTransferError);
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
      createWriteStreamSpy.mockRestore();
    }
  });

  test('an ENOSPC write error fails close with ProviderTransferError and removes the partial archive', async () => {
    const outputPath = path.join(tempDirectory, 'enospc-export');
    const archivePath = `${outputPath}.tar`;
    const realCreateWriteStream = fs.createWriteStream;
    let capturedOutStream: fs.WriteStream | undefined;

    const createWriteStreamSpy = jest
      .spyOn(fs, 'createWriteStream')
      .mockImplementationOnce((...args) => {
        capturedOutStream = realCreateWriteStream(...args);
        return capturedOutStream;
      });

    const provider = createLocalFileDestinationProvider({
      encryption: { enabled: false },
      compression: { enabled: false },
      file: { path: outputPath },
    });

    try {
      provider.bootstrap({ report: jest.fn() } as never);
      await new Promise<void>((resolve) => {
        capturedOutStream!.once('open', () => resolve());
      });
      expect(await fs.pathExists(archivePath)).toBe(true);

      const enospc = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      capturedOutStream!.emit('error', enospc);

      await expect(provider.close()).rejects.toThrow(
        "Your server doesn't have space to proceed with the import."
      );
      expect(await fs.pathExists(archivePath)).toBe(false);
    } finally {
      createWriteStreamSpy.mockRestore();
    }
  });

  test('rollback removes a partial archive when close rejects on a write error', async () => {
    const outputPath = path.join(tempDirectory, 'rollback-enospc-export');
    const archivePath = `${outputPath}.tar`;
    const realCreateWriteStream = fs.createWriteStream;
    let capturedOutStream: fs.WriteStream | undefined;

    const createWriteStreamSpy = jest
      .spyOn(fs, 'createWriteStream')
      .mockImplementationOnce((...args) => {
        capturedOutStream = realCreateWriteStream(...args);
        return capturedOutStream;
      });

    const provider = createLocalFileDestinationProvider({
      encryption: { enabled: false },
      compression: { enabled: false },
      file: { path: outputPath },
    });

    try {
      provider.bootstrap({ report: jest.fn() } as never);
      await new Promise<void>((resolve) => {
        capturedOutStream!.once('open', () => resolve());
      });
      expect(await fs.pathExists(archivePath)).toBe(true);

      const writeError = Object.assign(new Error('I/O error'), { code: 'EIO' });
      capturedOutStream!.emit('error', writeError);

      await expect(provider.rollback()).rejects.toThrow(/I\/O error/);
      expect(await fs.pathExists(archivePath)).toBe(false);
    } finally {
      createWriteStreamSpy.mockRestore();
    }
  });

  test('stage write stream reports the archive write error instead of a generic tar-closed error', async () => {
    const outputPath = path.join(tempDirectory, 'missing', 'export');
    const realCreateWriteStream = fs.createWriteStream;
    let capturedOutStream: fs.WriteStream | undefined;
    const createWriteStreamSpy = jest
      .spyOn(fs, 'createWriteStream')
      .mockImplementationOnce((...args) => {
        capturedOutStream = realCreateWriteStream(...args);
        return capturedOutStream;
      });

    try {
      const provider = createLocalFileDestinationProvider({
        encryption: { enabled: false },
        compression: { enabled: false },
        file: { path: outputPath },
      });

      await provider.bootstrap({ report: jest.fn() } as never);
      // Wait for the open to fail (missing directory) instead of sleeping for a fixed time
      await new Promise<void>((resolve) => {
        capturedOutStream!.once('error', () => resolve());
      });

      const writeStream = provider.createEntitiesWriteStream();
      await expect(pipeline(Readable.from([{ id: 1 }]), writeStream)).rejects.toThrow(
        /ENOENT|no such file/i
      );
    } finally {
      createWriteStreamSpy.mockRestore();
    }
  });

  test('close rejects instead of hanging when metadata serialization throws', async () => {
    const outputPath = path.join(tempDirectory, 'metadata-throws');
    const archivePath = `${outputPath}.tar`;
    const realCreateWriteStream = fs.createWriteStream;
    let capturedOutStream: fs.WriteStream | undefined;
    const createWriteStreamSpy = jest
      .spyOn(fs, 'createWriteStream')
      .mockImplementationOnce((...args) => {
        capturedOutStream = realCreateWriteStream(...args);
        return capturedOutStream;
      });

    const provider = createLocalFileDestinationProvider({
      encryption: { enabled: false },
      compression: { enabled: false },
      file: { path: outputPath },
    });

    provider.setMetadata('source', {
      createdAt: new Date().toISOString(),
      strapi: { version: '5.0.0' },
      toJSON() {
        throw new Error('metadata serialization failed');
      },
    } as never);

    try {
      provider.bootstrap({ report: jest.fn() } as never);
      await new Promise<void>((resolve) => {
        capturedOutStream!.once('open', () => resolve());
      });
      expect(await fs.pathExists(archivePath)).toBe(true);

      await expect(provider.close()).rejects.toThrow('metadata serialization failed');
      expect(await fs.pathExists(archivePath)).toBe(false);
    } finally {
      createWriteStreamSpy.mockRestore();
    }
  }, 5000);

  test('an asset write fails instead of hanging when the archive fails mid-entry', async () => {
    const outputPath = path.join(tempDirectory, 'asset-enospc-export');
    const archivePath = `${outputPath}.tar`;
    const realCreateWriteStream = fs.createWriteStream;
    let capturedOutStream: fs.WriteStream | undefined;
    const createWriteStreamSpy = jest
      .spyOn(fs, 'createWriteStream')
      .mockImplementationOnce((...args) => {
        capturedOutStream = realCreateWriteStream(...args);
        return capturedOutStream;
      });

    const provider = createLocalFileDestinationProvider({
      encryption: { enabled: false },
      compression: { enabled: false },
      file: { path: outputPath },
    });

    try {
      provider.bootstrap({ report: jest.fn() } as never);
      await new Promise<void>((resolve) => {
        capturedOutStream!.once('open', () => resolve());
      });

      const assets = provider.createAssetsWriteStream();
      assets.on('error', () => undefined);

      // The source never ends, so the asset entry stays open when the archive fails
      const stalledSource = new Readable({ read() {} });
      stalledSource.push('partial');

      const written = new Promise<unknown>((resolve) => {
        assets.write(
          {
            filename: 'stalled.png',
            metadata: { name: 'stalled.png' },
            stats: { size: 100 },
            stream: stalledSource,
          } as never,
          (error?: Error | null) => resolve(error)
        );
      });

      const enospc = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      capturedOutStream!.emit('error', enospc);

      await expect(written).resolves.toBeInstanceOf(ProviderTransferError);
      await expect(provider.close()).rejects.toBeInstanceOf(ProviderTransferError);
      expect(await fs.pathExists(archivePath)).toBe(false);
    } finally {
      createWriteStreamSpy.mockRestore();
    }
  }, 5000);

  test('close rejects and the write stream errors when stream packages fail to load', async () => {
    const loadError = new Error("Cannot find module 'stream-chain'");
    const loadStreamDeps = esmDeps.loadStreamDeps as jest.MockedFunction<
      typeof esmDeps.loadStreamDeps
    >;
    loadStreamDeps.mockRejectedValue(loadError);

    const outputPath = path.join(tempDirectory, 'export');
    const provider = createLocalFileDestinationProvider({
      encryption: { enabled: false },
      compression: { enabled: false },
      file: { path: outputPath },
    });

    try {
      await provider.bootstrap({ report: jest.fn() } as never);
      const writeStream = provider.createEntitiesWriteStream();
      expect(writeStream).toBeInstanceOf(Writable);

      const streamError = new Promise((resolve) => {
        writeStream.once('error', resolve);
      });
      writeStream.write({ id: 1 });

      await expect(provider.close()).rejects.toBe(loadError);
      await expect(streamError).resolves.toBe(loadError);
    } finally {
      loadStreamDeps.mockReset();
      loadStreamDeps.mockImplementation(() =>
        jest.requireActual<typeof esmDeps>('../../../../utils/esm-deps').loadStreamDeps()
      );
    }
  });
});
