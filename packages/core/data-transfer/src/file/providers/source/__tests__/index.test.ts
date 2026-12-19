import path from 'path';
import os from 'os';
import { gzipSync } from 'zlib';
import fs from 'fs-extra';
import tarStream from 'tar-stream';
import { pipeline } from 'stream/promises';
import type { ILocalFileSourceProviderOptions } from '..';

import { createLocalFileSourceProvider } from '..';
import * as esmDeps from '../../../../utils/esm-deps';
import {
  isFilePathInDirname,
  isPathEquivalent,
  unknownPathToPosix,
  validateAssetMetadata,
} from '../utils';
import { assertReadStreamBackpressure } from '../../../../__tests__/test-utils';
import { createEncryptionCipher } from '../../../../utils/encryption';

jest.mock('../../../../utils/esm-deps', () => {
  const actual = jest.requireActual('../../../../utils/esm-deps') as typeof esmDeps;
  return {
    ...actual,
    loadStreamDeps: jest.fn((...args: Parameters<typeof actual.loadStreamDeps>) =>
      actual.loadStreamDeps(...args)
    ),
  };
});

describe('File source provider', () => {
  const createTar = async (
    entries: Array<{ name: string; content: string | Buffer }>
  ): Promise<string> => {
    const tarPath = path.join(os.tmpdir(), `strapi-dt-assets-${Date.now()}-${Math.random()}.tar`);
    const pack = tarStream.pack();
    for (const entry of entries) {
      pack.entry({ name: entry.name }, entry.content);
    }
    pack.finalize();
    await pipeline(pack, fs.createWriteStream(tarPath));
    return tarPath;
  };

  test('bootstrap surfaces a stream dependency load failure', async () => {
    const loadError = new Error("Cannot find module 'stream-chain'");
    const loadStreamDeps = esmDeps.loadStreamDeps as jest.MockedFunction<
      typeof esmDeps.loadStreamDeps
    >;
    loadStreamDeps.mockRejectedValueOnce(loadError);

    const provider = createLocalFileSourceProvider({
      file: { path: './test-file' },
      compression: { enabled: false },
      encryption: { enabled: true, key: 'secret' },
    });

    try {
      await expect(provider.bootstrap({ report: jest.fn() } as never)).rejects.toBe(loadError);
    } finally {
      loadStreamDeps.mockReset();
      loadStreamDeps.mockImplementation(() =>
        jest.requireActual<typeof esmDeps>('../../../../utils/esm-deps').loadStreamDeps()
      );
    }
  });

  test('exposes createAssetsReadStream (starting the stream opens the backup file on disk)', () => {
    const options: ILocalFileSourceProviderOptions = {
      file: {
        path: './test-file',
      },
      compression: {
        enabled: false,
      },
      encryption: {
        enabled: false,
      },
    };
    const provider = createLocalFileSourceProvider(options);
    expect(provider.createAssetsReadStream).toEqual(expect.any(Function));
  });

  describe('utils', () => {
    const validAssetMetadata = {
      id: 1,
      name: 'photo.jpg',
      hash: 'photo',
      ext: '.jpg',
      mime: 'image/jpeg',
      size: 1,
      url: '/uploads/photo.jpg',
    };

    test.each(['id', 'name', 'hash', 'mime', 'size', 'url'])(
      'validateAssetMetadata rejects a missing %s',
      (field) => {
        const metadata: Record<string, unknown> = { ...validAssetMetadata };
        delete metadata[field];

        expect(() => validateAssetMetadata(metadata, 'photo.jpg')).toThrow(field);
      }
    );

    test('validateAssetMetadata rejects metadata for a different upload filename', () => {
      expect(() => validateAssetMetadata(validAssetMetadata, 'other.jpg')).toThrow(
        'does not match upload filename "other.jpg"'
      );
    });

    test('validateAssetMetadata accepts zero-byte files without an extension', () => {
      expect(
        validateAssetMetadata(
          {
            ...validAssetMetadata,
            name: 'photo',
            hash: 'photo',
            ext: undefined,
            size: 0,
            url: '/uploads/photo',
          },
          'photo'
        )
      ).toMatchObject({ hash: 'photo', size: 0 });
    });

    test('validateAssetMetadata treats null optional fields as absent', () => {
      expect(
        validateAssetMetadata(
          {
            ...validAssetMetadata,
            name: 'photo',
            ext: null,
            type: null,
            mainHash: null,
            url: '/uploads/photo',
          },
          'photo'
        )
      ).toMatchObject({ ext: null, type: null, mainHash: null });
    });

    test.each([
      [null, 'photonull'],
      [undefined, 'photoundefined'],
    ])('validateAssetMetadata accepts legacy filenames for a %s extension', (ext, filename) => {
      expect(
        validateAssetMetadata(
          {
            ...validAssetMetadata,
            name: 'photo',
            hash: 'photo',
            ext,
            url: '/uploads/photo',
          },
          filename
        )
      ).toMatchObject({ hash: 'photo' });
    });

    test('validateAssetMetadata accepts responsive format metadata', () => {
      expect(
        validateAssetMetadata(
          {
            ...validAssetMetadata,
            name: 'small_photo.jpg',
            hash: 'small_photo',
            type: 'small',
            mainHash: 'photo',
            url: '/uploads/small_photo.jpg',
          },
          'small_photo.jpg'
        )
      ).toMatchObject({ type: 'small', mainHash: 'photo' });
    });

    test('validateAssetMetadata rejects invalid optional field types', () => {
      expect(() => validateAssetMetadata({ ...validAssetMetadata, type: 1 }, 'photo.jpg')).toThrow(
        'type'
      );
    });

    const unknownConversionCases = [
      ['some/path/on/posix', 'some/path/on/posix'],
      ['some/path/on/posix/', 'some/path/on/posix/'],
      ['some/path/on/posix.jpg', 'some/path/on/posix.jpg'],
      ['file.jpg', 'file.jpg'],
      ['noextension', 'noextension'],
      ['some\\windows\\filename.jpg', 'some/windows/filename.jpg'],
      ['some\\windows\\noendingslash', 'some/windows/noendingslash'],
      ['some\\windows\\endingslash\\', 'some/windows/endingslash/'],
      ['some\\windows/mixed', 'some\\windows/mixed'], // improper usage resulting in invalid path if provided mixed windows path, but test expected behaviour
    ];
    test.each(unknownConversionCases)('unknownPathToPosix: %p -> %p', (input, expected) => {
      expect(unknownPathToPosix(input)).toEqual(expected);
    });

    const isFilePathInDirnameCases: [string, string, boolean][] = [
      // posix paths
      ['some/path/on/posix', 'some/path/on/posix/file.jpg', true],
      ['some/path/on/posix/', 'some/path/on/posix/file.jpg', true],
      ['./some/path/on/posix', 'some/path/on/posix/file.jpg', true],
      ['some/path/on/posix/', './some/path/on/posix/file.jpg', true],
      ['some/path/on/posix/', 'some/path/on/posix/', false], // invalid; second should include a filename
      ['some/path/on/posix', 'some/path/on/posix', false], // 'posix' in second should be interpreted as a filename
      ['', './file.jpg', true],
      ['./', './file.jpg', true],
      ['noextension', './noextension/file.jpg', true],
      ['./noextension', './noextension/file.jpg', true],
      ['./noextension', 'noextension/file.jpg', true],
      ['noextension', 'noextension/noextension', true],
      // win32 paths
      ['some/path/on/win32', 'some\\path\\on\\win32\\file.jpg', true],
      ['some/path/on/win32/', 'some\\path\\on\\win32\\file.jpg', true],
      ['some/path/on/win32/', 'some\\path\\on\\win32\\', false], // invalid; second should include a filename
      ['some/path/on/win32', 'some\\path\\on\\win32', false], // 'win32' in second should be interpreted as a filename
      ['', '.\\file.jpg', true],
      ['./', '.\\file.jpg', true],
      ['noextension', '.\\noextension\\file.jpg', true],
      ['./noextension', '.\\noextension\\file.jpg', true],
      ['./noextension', 'noextension\\file.jpg', true],
      ['noextension', 'noextension\\noextension', true],
      // no path structure
      ['', 'file.jpg', true],
      ['noextension', 'noextension', false], // second case is a file
    ];
    test.each(isFilePathInDirnameCases)(
      'isFilePathInDirname: %p : %p -> %p',
      (inputA, inputB, expected) => {
        expect(isFilePathInDirname(inputA, inputB)).toEqual(expected);
      }
    );

    const isPathEquivalentCases: [string, string, boolean][] = [
      // POSITIVES
      // root level
      ['file.jpg', 'file.jpg', true],
      ['file.jpg', '.\\file.jpg', true],
      ['file.jpg', './file.jpg', true],
      // cwd root level (posix)
      ['./file.jpg', 'file.jpg', true],
      ['./file.jpg', './file.jpg', true],
      ['./file.jpg', '.\\file.jpg', true],
      // cwd root level (win32)
      ['.\\file.jpg', 'file.jpg', true],
      ['.\\file.jpg', './file.jpg', true],
      ['.\\file.jpg', '.\\file.jpg', true],
      // directory with file (posix)
      ['one/two/file.jpg', 'one/two/file.jpg', true],
      ['one/two/file.jpg', './one/two/file.jpg', true],
      ['one/two/file.jpg', 'one\\two\\file.jpg', true],
      ['one/two/file.jpg', '.\\one\\two\\file.jpg', true],
      // cwd with file (posix)
      ['./one/two/file.jpg', 'one/two/file.jpg', true],
      ['./one/two/file.jpg', './one/two/file.jpg', true],
      ['./one/two/file.jpg', 'one\\two\\file.jpg', true],
      ['./one/two/file.jpg', '.\\one\\two\\file.jpg', true],
      // directory with file (win32)
      ['one\\two\\file.jpg', 'one/two/file.jpg', true],
      ['one\\two\\file.jpg', './one/two/file.jpg', true],
      ['one\\two\\file.jpg', '.\\one\\two\\file.jpg', true],
      ['one\\two\\file.jpg', 'one\\two\\file.jpg', true],
      // cwd with file (win32)
      ['.\\one\\two\\file.jpg', 'one/two/file.jpg', true],
      ['.\\one\\two\\file.jpg', './one/two/file.jpg', true],
      ['.\\one\\two\\file.jpg', '.\\one\\two\\file.jpg', true],
      ['.\\one\\two\\file.jpg', 'one\\two\\file.jpg', true],
      // special characters
      [".\\one\\two\\fi ' ^&*() le.jpg", "one/two/fi ' ^&*() le.jpg", true], // valid characters on win32
      ['test/backslash\\file.jpg', 'test/backslash\\file.jpg', true], // backlash is valid on posix but not win32

      // NEGATIVES
      ['file.jpg', 'one/file.jpg', false],
      ['file.jpg', 'one\\file.jpg', false],
      ['file.jpg', '/file.jpg', false],
      ['file.jpg', '\\file.jpg', false],
      ['one/file.jpg', '\\one\\file.jpg', false],
      ['one/file.jpg', '/one/file.jpg', false],
      ['one/file.jpg', 'file.jpg', false],
      ['test/mixedslash\\file.jpg', 'test/mixedslash/file.jpg', false], // windows path with mixed path separators should fail
    ];
    test.each(isPathEquivalentCases)(
      'isPathEquivalent: %p : %p -> %p',
      (inputA, inputB, expected) => {
        expect(isPathEquivalent(inputA, inputB)).toEqual(expected);
      }
    );
  });

  describe('asset preflight', () => {
    const archiveMetadata = {
      createdAt: new Date().toISOString(),
      strapi: { version: '1.0.0' },
    };
    const assetMetadata = {
      id: 1,
      name: 'photo.jpg',
      hash: 'photo',
      ext: '.jpg',
      mime: 'image/jpeg',
      size: 1,
      url: '/uploads/photo.jpg',
    };

    test('accepts an archive when every upload has valid sidecar metadata', async () => {
      const tarPath = await createTar([
        { name: 'metadata.json', content: JSON.stringify(archiveMetadata) },
        { name: 'assets/uploads/photo.jpg', content: 'jpeg-bytes' },
        {
          name: 'assets/metadata/photo.jpg.json',
          content: JSON.stringify(assetMetadata),
        },
      ]);
      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });

      await provider.bootstrap({ report: jest.fn() } as never);
      await expect(provider.validateStage('assets')).resolves.toBeUndefined();

      const assets = [];
      const stream = provider.createAssetsReadStream();
      for await (const asset of stream) {
        assets.push(asset);
        asset.stream.resume();
      }
      expect(assets).toHaveLength(1);
      expect(assets[0].metadata).toMatchObject({ id: 1, hash: 'photo' });

      await fs.remove(tarPath);
    });

    test('validates and restores a compressed encrypted archive', async () => {
      const tarPath = await createTar([
        { name: 'metadata.json', content: JSON.stringify(archiveMetadata) },
        { name: 'assets/uploads/photo.jpg', content: 'jpeg-bytes' },
        { name: 'assets/metadata/photo.jpg.json', content: JSON.stringify(assetMetadata) },
      ]);
      const key = 'preflight-test-key';
      const cipher = createEncryptionCipher(key);
      const encryptedArchive = Buffer.concat([
        cipher.update(gzipSync(await fs.readFile(tarPath))),
        cipher.final(),
      ]);
      await fs.writeFile(tarPath, encryptedArchive);
      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: true },
        encryption: { enabled: true, key },
      });

      await provider.bootstrap({ report: jest.fn() } as never);
      await expect(provider.validateStage('assets')).resolves.toBeUndefined();

      const assets = [];
      const stream = provider.createAssetsReadStream();
      for await (const asset of stream) {
        assets.push(asset);
        asset.stream.resume();
      }
      expect(assets).toHaveLength(1);
      expect(assets[0].metadata).toMatchObject({ id: 1, hash: 'photo' });

      await fs.remove(tarPath);
    });

    test('rejects an archive with a missing asset sidecar', async () => {
      const tarPath = await createTar([
        { name: 'metadata.json', content: JSON.stringify(archiveMetadata) },
        { name: 'assets/uploads/photo.jpg', content: 'jpeg-bytes' },
      ]);
      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });

      await provider.bootstrap({ report: jest.fn() } as never);
      await expect(provider.validateStage('assets')).rejects.toThrow(
        'Asset metadata preflight failed: missing sidecar metadata for "photo.jpg"'
      );

      await fs.remove(tarPath);
    });

    test('rejects an archive with incomplete object asset metadata', async () => {
      const tarPath = await createTar([
        { name: 'metadata.json', content: JSON.stringify(archiveMetadata) },
        { name: 'assets/uploads/photo.jpg', content: 'jpeg-bytes' },
        { name: 'assets/metadata/photo.jpg.json', content: '{}' },
      ]);
      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });

      await provider.bootstrap({ report: jest.fn() } as never);
      await expect(provider.validateStage('assets')).rejects.toThrow(
        'Asset sidecar metadata has invalid required fields'
      );

      await fs.remove(tarPath);
    });

    test('rejects an archive with non-object asset sidecar JSON', async () => {
      const tarPath = await createTar([
        { name: 'metadata.json', content: JSON.stringify(archiveMetadata) },
        { name: 'assets/uploads/photo.jpg', content: 'jpeg-bytes' },
        { name: 'assets/metadata/photo.jpg.json', content: 'null' },
      ]);
      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });

      await provider.bootstrap({ report: jest.fn() } as never);
      await expect(provider.validateStage('assets')).rejects.toThrow(
        'Asset sidecar metadata must be a JSON object'
      );

      await fs.remove(tarPath);
    });

    test('rejects an archive with malformed asset sidecar JSON', async () => {
      const tarPath = await createTar([
        { name: 'metadata.json', content: JSON.stringify(archiveMetadata) },
        { name: 'assets/uploads/photo.jpg', content: 'jpeg-bytes' },
        { name: 'assets/metadata/photo.jpg.json', content: '{not valid json' },
      ]);
      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });

      await provider.bootstrap({ report: jest.fn() } as never);
      await expect(provider.validateStage('assets')).rejects.toThrow(
        'Asset metadata preflight failed for "photo.jpg.json"'
      );

      await fs.remove(tarPath);
    });
  });

  test('rejects a malformed JSONL line', async () => {
    const tarPath = await createTar([
      {
        name: 'metadata.json',
        content: JSON.stringify({
          createdAt: new Date().toISOString(),
          strapi: { version: '1.0.0' },
        }),
      },
      { name: 'entities/entities_00001.jsonl', content: '{not json\n' },
    ]);
    const provider = createLocalFileSourceProvider({
      file: { path: tarPath },
      compression: { enabled: false },
      encryption: { enabled: false },
    });

    await provider.bootstrap({ report: jest.fn() } as never);

    const stream = provider.createEntitiesReadStream();
    const readAll = async () => {
      for await (const chunk of stream) {
        expect(chunk).toBeDefined();
      }
    };

    await expect(readAll()).rejects.toThrow(/Error parsing backup files/);
    await fs.remove(tarPath);
  });

  describe('last JSONL line without a trailing newline', () => {
    const readEntities = async (content: string) => {
      const tarPath = await createTar([
        {
          name: 'metadata.json',
          content: JSON.stringify({
            createdAt: new Date().toISOString(),
            strapi: { version: '1.0.0' },
          }),
        },
        { name: 'entities/entities_00001.jsonl', content },
      ]);
      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });

      try {
        await provider.bootstrap({ report: jest.fn() } as never);
        const entities: unknown[] = [];
        for await (const chunk of provider.createEntitiesReadStream()) {
          entities.push(chunk);
        }
        return entities;
      } finally {
        await fs.remove(tarPath);
      }
    };

    test('is read', async () => {
      await expect(readEntities('{"id":1}\n{"id":2}')).resolves.toEqual([{ id: 1 }, { id: 2 }]);
    });

    test('is rejected when malformed', async () => {
      await expect(readEntities('{"id":1}\n{not json')).rejects.toThrow(
        /Error parsing backup files/
      );
    });
  });

  describe('reading a backup archive', () => {
    const archiveMetadata = {
      createdAt: new Date().toISOString(),
      strapi: { version: '1.0.0' },
    };
    const sidecar = (hash: string, ext: string, size: number) => ({
      id: 1,
      name: `${hash}${ext}`,
      hash,
      ext,
      mime: 'application/octet-stream',
      size,
      url: `/uploads/${hash}${ext}`,
    });

    // Large enough to arrive in many chunks, so the asset body crosses tar input boundaries.
    const bigAsset = Buffer.alloc(3 * 1024 * 1024 + 123);
    for (let i = 0; i < bigAsset.length; i += 1) {
      bigAsset[i] = (i * 31) % 251;
    }
    const smallAsset = Buffer.from('small asset content');

    const backupEntries = [
      { name: 'metadata.json', content: JSON.stringify(archiveMetadata) },
      { name: 'schemas/schemas_00001.jsonl', content: '{"uid":"api::a.a"}\n' },
      { name: 'entities/entities_00001.jsonl', content: '{"id":1}\n{"id":2}\n' },
      { name: 'links/links_00001.jsonl', content: '{"left":1}\n' },
      { name: 'configuration/configuration_00001.jsonl', content: '{"key":"k"}\n' },
      { name: 'assets/uploads/big.bin', content: bigAsset },
      {
        name: 'assets/metadata/big.bin.json',
        content: JSON.stringify(sidecar('big', '.bin', bigAsset.length)),
      },
      { name: 'assets/uploads/small.txt', content: smallAsset },
      {
        name: 'assets/metadata/small.txt.json',
        content: JSON.stringify(sidecar('small', '.txt', smallAsset.length)),
      },
    ];

    const readStream = async (stream: NodeJS.ReadableStream) => {
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.from(chunk as Buffer));
      }
      return Buffer.concat(chunks);
    };

    const collect = async (stream: NodeJS.ReadableStream) => {
      const items: unknown[] = [];
      for await (const item of stream) {
        items.push(item);
      }
      return items;
    };

    test.each([
      ['a .tar file', false],
      ['a .tar.gz file', true],
    ])('reads every stage and the asset bytes from %s', async (_label, compressed) => {
      const tarPath = await createTar(backupEntries);
      if (compressed) {
        await fs.writeFile(tarPath, gzipSync(await fs.readFile(tarPath)));
      }
      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: compressed },
        encryption: { enabled: false },
      });

      try {
        await provider.bootstrap({ report: jest.fn() } as never);
        await expect(provider.getMetadata()).resolves.toMatchObject({
          strapi: { version: '1.0.0' },
        });
        await expect(collect(provider.createSchemasReadStream())).resolves.toEqual([
          { uid: 'api::a.a' },
        ]);
        await expect(collect(provider.createEntitiesReadStream())).resolves.toEqual([
          { id: 1 },
          { id: 2 },
        ]);
        await expect(collect(provider.createLinksReadStream())).resolves.toEqual([{ left: 1 }]);
        await expect(collect(provider.createConfigurationReadStream())).resolves.toEqual([
          { key: 'k' },
        ]);

        await provider.validateStage('assets');

        const assets: Array<{ filename: string; size: number; content: Buffer; hash: string }> = [];
        for await (const asset of provider.createAssetsReadStream()) {
          assets.push({
            filename: asset.filename,
            size: asset.stats.size,
            hash: asset.metadata.hash,
            content: await readStream(asset.stream),
          });
        }

        expect(assets.map(({ filename }) => filename)).toEqual(['big.bin', 'small.txt']);
        expect(assets[0].size).toBe(bigAsset.length);
        expect(assets[0].hash).toBe('big');
        expect(assets[0].content.equals(bigAsset)).toBe(true);
        expect(assets[1].size).toBe(smallAsset.length);
        expect(assets[1].content.equals(smallAsset)).toBe(true);
      } finally {
        await fs.remove(tarPath);
      }
    });

    test('reads asset metadata from the archive when validateStage did not run', async () => {
      const tarPath = await createTar(backupEntries);
      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });

      try {
        await provider.bootstrap({ report: jest.fn() } as never);
        const metadata: string[] = [];
        for await (const asset of provider.createAssetsReadStream()) {
          metadata.push(asset.metadata.hash);
          asset.stream.resume();
        }
        expect(metadata).toEqual(['big', 'small']);
      } finally {
        await fs.remove(tarPath);
      }
    });

    test('fails the assets stream when an upload has no sidecar and validateStage did not run', async () => {
      const tarPath = await createTar([
        { name: 'metadata.json', content: JSON.stringify(archiveMetadata) },
        { name: 'assets/uploads/photo.jpg', content: 'jpeg-bytes' },
      ]);
      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });

      try {
        await provider.bootstrap({ report: jest.fn() } as never);
        await expect(collect(provider.createAssetsReadStream())).rejects.toThrow(
          'Failed to read metadata for photo.jpg'
        );
      } finally {
        await fs.remove(tarPath);
      }
    });

    test('moves to the next asset when the consumer destroys an asset stream unread', async () => {
      const tarPath = await createTar(backupEntries);
      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });

      try {
        await provider.bootstrap({ report: jest.fn() } as never);
        await provider.validateStage('assets');

        const contents: Array<Buffer | null> = [];
        for await (const asset of provider.createAssetsReadStream()) {
          if (asset.filename === 'big.bin') {
            asset.stream.destroy();
            contents.push(null);
          } else {
            contents.push(await readStream(asset.stream));
          }
        }

        expect(contents).toHaveLength(2);
        expect(contents[1]?.equals(smallAsset)).toBe(true);
      } finally {
        await fs.remove(tarPath);
      }
    });

    test('does not hang when the assets stream is destroyed while an asset is unread', async () => {
      const tarPath = await createTar(backupEntries);
      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });

      try {
        await provider.bootstrap({ report: jest.fn() } as never);
        await provider.validateStage('assets');

        const stream = provider.createAssetsReadStream();
        const [asset] = await new Promise<any[]>((resolve) => {
          stream.once('data', (data) => resolve([data]));
        });
        stream.destroy();

        // The pending asset body is released, so its stream closes instead of waiting forever.
        await new Promise<void>((resolve) => {
          if (asset.stream.destroyed) {
            resolve();
          } else {
            asset.stream.once('close', () => resolve());
          }
        });
        expect(asset.stream.destroyed).toBe(true);
      } finally {
        await fs.remove(tarPath);
      }
    });

    test('ignores entries in assets/uploads that are not regular files', async () => {
      const tarPath = path.join(os.tmpdir(), `strapi-dt-assets-${Date.now()}-${Math.random()}.tar`);
      const pack = tarStream.pack();
      pack.entry({ name: 'metadata.json' }, JSON.stringify(archiveMetadata));
      pack.entry({ name: 'assets/uploads/', type: 'directory' });
      pack.entry({
        name: 'assets/uploads/link.txt',
        type: 'symlink',
        linkname: '../../etc/passwd',
      });
      pack.entry({ name: 'assets/uploads/small.txt' }, smallAsset);
      pack.entry(
        { name: 'assets/metadata/small.txt.json' },
        JSON.stringify(sidecar('small', '.txt', smallAsset.length))
      );
      pack.finalize();
      await pipeline(pack, fs.createWriteStream(tarPath));

      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });

      try {
        await provider.bootstrap({ report: jest.fn() } as never);
        await provider.validateStage('assets');
        const filenames: string[] = [];
        for await (const asset of provider.createAssetsReadStream()) {
          filenames.push(asset.filename);
          asset.stream.resume();
        }
        expect(filenames).toEqual(['small.txt']);
      } finally {
        await fs.remove(tarPath);
      }
    });

    test('closes the backup file once metadata.json is read', async () => {
      const tarPath = await createTar(backupEntries);
      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });
      const createReadStream = jest.spyOn(fs, 'createReadStream');

      try {
        await provider.bootstrap({ report: jest.fn() } as never);
        const [fileStream] = createReadStream.mock.results.map(({ value }) => value);
        await new Promise<void>((resolve) => {
          if (fileStream.closed) {
            resolve();
          } else {
            fileStream.once('close', () => resolve());
          }
        });
        // metadata.json is the first entry: the 3 MiB asset after it is not read
        expect(fileStream.bytesRead).toBeLessThan(bigAsset.length);
      } finally {
        createReadStream.mockRestore();
        await fs.remove(tarPath);
      }
    });

    test('bootstrap rejects an archive without metadata.json', async () => {
      const tarPath = await createTar([
        { name: 'entities/entities_00001.jsonl', content: '{"id":1}\n' },
      ]);
      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });

      try {
        await expect(provider.bootstrap({ report: jest.fn() } as never)).rejects.toThrow(
          `File '${tarPath}' is not a valid Strapi data file.`
        );
      } finally {
        await fs.remove(tarPath);
      }
    });

    test('bootstrap rejects a file that is not an archive', async () => {
      const filePath = path.join(os.tmpdir(), `strapi-dt-not-tar-${Date.now()}.tar`);
      await fs.writeFile(filePath, 'x'.repeat(4096));
      const provider = createLocalFileSourceProvider({
        file: { path: filePath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });

      try {
        await expect(provider.bootstrap({ report: jest.fn() } as never)).rejects.toThrow(
          'is not a valid Strapi data file'
        );
      } finally {
        await fs.remove(filePath);
      }
    });

    test('fails the entities stream when the archive is truncated', async () => {
      const tarPath = await createTar([
        { name: 'metadata.json', content: JSON.stringify(archiveMetadata) },
        {
          name: 'entities/entities_00001.jsonl',
          content: `${Array.from({ length: 2000 }, (_, id) => JSON.stringify({ id })).join('\n')}\n`,
        },
      ]);
      const full = await fs.readFile(tarPath);
      // Cut the archive in the middle of the body of the JSONL entry
      await fs.writeFile(tarPath, full.subarray(0, 512 * 3 + 4096));
      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });

      try {
        await provider.bootstrap({ report: jest.fn() } as never);
        await expect(collect(provider.createEntitiesReadStream())).rejects.toThrow(
          /Error parsing backup files from backup file entities\/entities_00001\.jsonl/
        );
      } finally {
        await fs.remove(tarPath);
      }
    });
  });

  describe('Backpressure', () => {
    test('entities read stream pauses under backpressure when reading from tar', async () => {
      const tmpDir = os.tmpdir();
      const tarPath = path.join(tmpDir, `strapi-dt-backpressure-${Date.now()}.tar`);
      const pack = tarStream.pack();

      pack.entry(
        { name: 'metadata.json' },
        JSON.stringify({
          createdAt: new Date().toISOString(),
          strapi: { version: '1.0.0' },
        })
      );
      const entityLines = Array.from(
        { length: 25 },
        (_, i) => `${JSON.stringify({ uid: 'api::foo.foo', id: i + 1, title: `Entity ${i}` })}\n`
      ).join('');
      pack.entry({ name: 'entities/entities_00000.jsonl' }, entityLines);
      pack.finalize();

      const writeStream = fs.createWriteStream(tarPath);
      await pipeline(pack, writeStream);

      const provider = createLocalFileSourceProvider({
        file: { path: tarPath },
        compression: { enabled: false },
        encryption: { enabled: false },
      });
      await provider.bootstrap();

      const stream = provider.createEntitiesReadStream();
      const { sourcePaused, chunks } = await assertReadStreamBackpressure(stream, {
        delayMs: 12,
        minChunksForBackpressure: 10,
      });

      await fs.remove(tarPath).catch(() => {});

      expect(sourcePaused).toBe(true);
      expect(chunks.length).toBe(25);
    }, 8000);
  });
});
