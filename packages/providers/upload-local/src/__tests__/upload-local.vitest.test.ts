import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import localProvider from '../index';

describe('Local provider', () => {
  let publicDir: string;
  let uploadsDir: string;

  beforeAll(() => {
    // Use a real temp dir: under Vitest, fs-extra.pathExistsSync is bound to the
    // real fs (memfs mocks of `fs` alone do not cover it).
    publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-upload-local-'));
    uploadsDir = path.join(publicDir, 'uploads');
    fs.mkdirSync(uploadsDir);

    global.strapi = {
      dirs: { static: { public: publicDir } },
      log: { warn: vi.fn() },
    } as any;
  });

  afterAll(() => {
    fs.rmSync(publicDir, { recursive: true, force: true });
    global.strapi.dirs = undefined as any;
  });

  describe('upload', () => {
    test('Should have relative url to file object', async () => {
      const providerInstance = localProvider.init({});

      const file = {
        name: 'test',
        size: 100,
        url: '/',
        path: '/tmp/',
        hash: 'test',
        ext: '.json',
        mime: 'application/json',
        buffer: Buffer.from(''),
      } as any;

      await providerInstance.upload(file);

      expect(file.url).toBeDefined();
      expect(file.url).toEqual('/uploads/test.json');
    });
  });

  describe('checkFileSize', () => {
    // `size` is in KB, `sizeLimit` in bytes
    const file = { name: 'big.png', size: 2000 } as any;

    test('Puts the code and the limit in the error details', () => {
      const providerInstance = localProvider.init({});

      expect(() => providerInstance.checkFileSize(file, { sizeLimit: 1000000 })).toThrow(
        expect.objectContaining({
          name: 'PayloadTooLargeError',
          message: 'big.png exceeds size limit of 1 MB.',
          details: { code: 'SizeLimitExceeded', limit: 1000000 },
        })
      );
    });

    test('Accepts a file within the limit', () => {
      const providerInstance = localProvider.init({});

      expect(() => providerInstance.checkFileSize(file, { sizeLimit: 2000000 })).not.toThrow();
    });

    test('Names the deprecated providerOptions.sizeLimit when it is the limit that applied', () => {
      const emitWarning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
      const providerInstance = localProvider.init({ sizeLimit: 1000000 });

      expect(emitWarning).toHaveBeenCalledWith(expect.stringContaining('[deprecated]'));
      expect(() => providerInstance.checkFileSize(file, { sizeLimit: 5000000 })).toThrow(
        expect.objectContaining({
          name: 'PayloadTooLargeError',
          message: 'big.png exceeds size limit of 1 MB.',
          details: {
            code: 'SizeLimitExceeded',
            limit: 1000000,
            setting: 'upload.config.providerOptions.sizeLimit',
          },
        })
      );

      emitWarning.mockRestore();
    });
  });

  describe('replace', () => {
    test('Should overwrite file at same hash and set url', async () => {
      const providerInstance = localProvider.init({});

      const oldFile = {
        name: 'replace-me',
        size: 100,
        url: '/uploads/replace_hash.json',
        hash: 'replace_hash',
        ext: '.json',
        mime: 'application/json',
      } as any;

      // Seed an existing file
      await providerInstance.upload({
        ...oldFile,
        buffer: Buffer.from('old'),
      });

      const newFile = {
        name: 'replace-me',
        size: 100,
        url: '/',
        hash: 'replace_hash',
        ext: '.json',
        mime: 'application/json',
        buffer: Buffer.from('new'),
      } as any;

      await providerInstance.replace(newFile, oldFile);

      expect(newFile.url).toEqual('/uploads/replace_hash.json');
      expect(fs.readFileSync(path.join(uploadsDir, 'replace_hash.json')).toString()).toEqual('new');
    });

    test('Should delete the old file when hash changes', async () => {
      const providerInstance = localProvider.init({});

      const oldFile = {
        name: 'old',
        size: 100,
        hash: 'old_hash_to_remove',
        ext: '.json',
        mime: 'application/json',
      } as any;

      await providerInstance.upload({
        ...oldFile,
        buffer: Buffer.from('old'),
      });

      expect(fs.existsSync(path.join(uploadsDir, 'old_hash_to_remove.json'))).toBe(true);

      const newFile = {
        name: 'new',
        size: 100,
        hash: 'new_hash',
        ext: '.json',
        mime: 'application/json',
        buffer: Buffer.from('new'),
      } as any;

      await providerInstance.replace(newFile, oldFile);

      expect(newFile.url).toEqual('/uploads/new_hash.json');
      expect(fs.existsSync(path.join(uploadsDir, 'new_hash.json'))).toBe(true);
      expect(fs.existsSync(path.join(uploadsDir, 'old_hash_to_remove.json'))).toBe(false);
    });
  });

  describe('durability', () => {
    const oldFile = { name: 'old', hash: 'durable_old', ext: '.txt' } as any;
    const realOpen = fs.promises.open;
    const realFsync = fs.fsync;

    let events: string[];
    let folderSyncError: NodeJS.ErrnoException | undefined;

    const createFile = () =>
      ({
        name: 'new',
        hash: 'durable_new',
        ext: '.txt',
        buffer: Buffer.from('content'),
        stream: Readable.from([Buffer.from('content')]),
      }) as any;

    const writers = [
      ['upload', (provider: any, file: any) => provider.upload(file)],
      ['uploadStream', (provider: any, file: any) => provider.uploadStream(file)],
      ['replace', (provider: any, file: any) => provider.replace(file, oldFile)],
      ['replaceStream', (provider: any, file: any) => provider.replaceStream(file, oldFile)],
    ] as const;

    const oldPath = () => path.join(uploadsDir, 'durable_old.txt');

    beforeEach(() => {
      events = [];
      folderSyncError = undefined;
      fs.writeFileSync(oldPath(), 'old');

      vi.spyOn(fs, 'fsync').mockImplementation(((fd: number, callback: fs.NoParamCallback) => {
        events.push(`file:${fs.fstatSync(fd).size}:old=${fs.existsSync(oldPath())}`);
        realFsync(fd, callback);
      }) as typeof fs.fsync);

      vi.spyOn(fs.promises, 'open').mockImplementation(async (target, ...args) => {
        const handle = await realOpen(target, ...args);
        vi.spyOn(handle, 'sync').mockImplementation(async () => {
          events.push(`folder:${target === uploadsDir}:old=${fs.existsSync(oldPath())}`);
          if (folderSyncError) {
            throw folderSyncError;
          }
        });
        return handle;
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
      fs.rmSync(oldPath(), { force: true });
      fs.rmSync(path.join(uploadsDir, 'durable_new.txt'), { force: true });
    });

    test.each(writers)(
      '%s syncs the whole file, then its folder, before it resolves',
      async (_name, write) => {
        const file = createFile();

        await write(localProvider.init({}), file);

        // The old file is still there at both points: replacing removes it last.
        expect(events).toEqual(['file:7:old=true', 'folder:true:old=true']);
        expect(file.url).toBe('/uploads/durable_new.txt');
      }
    );

    test.each(writers)('%s rejects when the file cannot be synced', async (_name, write) => {
      const error = Object.assign(new Error('i/o error'), { code: 'EIO' });
      vi.mocked(fs.fsync).mockImplementation(((_fd: number, callback: fs.NoParamCallback) =>
        callback(error)) as typeof fs.fsync);
      const file = createFile();

      await expect(write(localProvider.init({}), file)).rejects.toBe(error);

      expect(file.url).toBeUndefined();
      expect(fs.existsSync(oldPath())).toBe(true);
    });

    test.each(writers)('%s rejects when the folder cannot be synced', async (_name, write) => {
      folderSyncError = Object.assign(new Error('i/o error'), { code: 'EIO' });
      const file = createFile();

      await expect(write(localProvider.init({}), file)).rejects.toBe(folderSyncError);

      expect(file.url).toBeUndefined();
      expect(fs.existsSync(oldPath())).toBe(true);
    });

    describe('when the folder sync is not possible', () => {
      const realPlatform = process.platform;
      const setPlatform = (value: string) => Object.defineProperty(process, 'platform', { value });

      beforeEach(() => {
        vi.mocked(strapi.log.warn).mockClear();
      });

      afterEach(() => {
        setPlatform(realPlatform);
      });

      test.each(['EACCES', 'EPERM', 'EINVAL', 'ENOTSUP'])(
        'Accepts the uploads and warns once (%s)',
        async (code) => {
          setPlatform('linux');
          folderSyncError = Object.assign(new Error('unsupported'), { code });
          const provider = localProvider.init({});
          const file = createFile();

          await provider.uploadStream(file);
          await provider.upload(createFile());

          expect(file.url).toBe('/uploads/durable_new.txt');
          expect(strapi.log.warn).toHaveBeenCalledTimes(1);
          expect(strapi.log.warn).toHaveBeenCalledWith(expect.stringContaining(code));
        }
      );

      test('Does not warn on Windows, which never supports it', async () => {
        setPlatform('win32');
        folderSyncError = Object.assign(new Error('unsupported'), { code: 'EPERM' });
        const file = createFile();

        await localProvider.init({}).uploadStream(file);

        expect(file.url).toBe('/uploads/durable_new.txt');
        expect(strapi.log.warn).not.toHaveBeenCalled();
      });
    });
  });
});
