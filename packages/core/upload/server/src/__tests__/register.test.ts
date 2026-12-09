import { join } from 'path';
import { Readable } from 'stream';

jest.mock('sharp', () => {
  return {
    __esModule: true,
    default: Object.assign(jest.fn(), {
      cache: jest.fn(),
      concurrency: jest.fn(),
    }),
  };
});

/* eslint-disable import/first -- mock runs before `sharp` import */
import sharp from 'sharp';
import { register } from '../register';
import createProviderService from '../services/provider';
import { getProviderName, isProviderFile } from '../utils/provider-name';
/* eslint-enable import/first */

const exampleMiddlewaresConfig = [
  {
    name: 'strapi::security',
    config: {
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'connect-src': ["'self'", 'https:'],
          'img-src': ["'self'", 'data:', 'blob:', 'https://exampledomain.global.strapi.io'],
          'media-src': ["'self'", 'data:', 'blob:', 'https://exampledomain.global.strapi.io'],
          upgradeInsecureRequests: null,
        },
      },
    },
  },
];

jest.mock('@strapi/provider-upload-local', () => ({
  name: 'local',
  init() {
    global.strapi.config.set('middlewares', exampleMiddlewaresConfig);

    return {
      uploadStream: jest.fn(),
      upload: jest.fn(),
      delete: jest.fn(),
    };
  },
}));

// The upload service removes `file.buffer` once `upload` returns, so record it at call time.
const uploadedContents: string[] = [];
const uploadOnlyUpload = jest.fn(async (file: { buffer: Buffer }) => {
  uploadedContents.push(file.buffer.toString());
});

// Not resolvable as `@strapi/provider-upload-*`, so register loads it by its own name.
jest.mock(
  'upload-only-with-undefined-stream',
  () => ({
    init() {
      return {
        upload: uploadOnlyUpload,
        uploadStream: undefined,
        delete: jest.fn(),
      };
    },
  }),
  { virtual: true }
);

const createStrapiMock = (uploadConfig: unknown): any => ({
  dirs: { app: { root: process.cwd() }, static: { public: join(process.cwd(), 'public') } },
  plugins: { upload: {} },
  db: { migrations: { providers: { internal: { register: jest.fn() } } } },
  server: { app: { on: jest.fn() }, routes: jest.fn() },
  admin: { services: { permission: { actionProvider: { registerMany: jest.fn() } } } },
  config: {
    get: jest.fn().mockReturnValue(uploadConfig),
    set: jest.fn(),
  },
  get: jest.fn().mockReturnValue({ add: jest.fn() }),
});

describe('Upload plugin register', () => {
  describe('routes and provider middlewares', () => {
    test('The upload plugin registers the /upload route', async () => {
      const registerRoute = jest.fn();

      global.strapi = {
        dirs: { app: { root: process.cwd() }, static: { public: join(process.cwd(), 'public') } },
        plugins: { upload: {} },
        db: { migrations: { providers: { internal: { register: jest.fn() } } } },
        server: { app: { on: jest.fn() }, routes: registerRoute },
        admin: { services: { permission: { actionProvider: { registerMany: jest.fn() } } } },
        config: {
          get: jest.fn().mockReturnValueOnce({ provider: 'local' }),
          set: jest.fn(),
        },
        get: jest.fn().mockReturnValue({ add: jest.fn() }),
      } as any;

      await register({ strapi });

      expect(registerRoute).toHaveBeenCalledTimes(1);
    });

    test('Strapi config can programatically be extended by providers', async () => {
      const setConfig = jest.fn();

      global.strapi = {
        dirs: { app: { root: process.cwd() }, static: { public: join(process.cwd(), 'public') } },
        plugins: { upload: {} },
        db: { migrations: { providers: { internal: { register: jest.fn() } } } },
        server: { app: { on: jest.fn() }, routes: jest.fn() },
        admin: { services: { permission: { actionProvider: { registerMany: jest.fn() } } } },
        config: {
          get: jest.fn().mockReturnValueOnce({ provider: 'local' }),
          set: setConfig,
        },
        get: jest.fn().mockReturnValue({ add: jest.fn() }),
      } as any;

      await register({ strapi });

      expect(setConfig).toHaveBeenCalledWith('middlewares', exampleMiddlewaresConfig);
    });
  });

  describe('sharp', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    test('uses sharp.cache false and sharp.concurrency 1 from defaults', async () => {
      const registerRoute = jest.fn();

      global.strapi = {
        dirs: { app: { root: process.cwd() }, static: { public: join(process.cwd(), 'public') } },
        plugins: { upload: {} },
        db: { migrations: { providers: { internal: { register: jest.fn() } } } },
        server: { app: { on: jest.fn() }, routes: registerRoute },
        admin: { services: { permission: { actionProvider: { registerMany: jest.fn() } } } },
        config: {
          get: jest.fn().mockReturnValue({ provider: 'local' }),
          set: jest.fn(),
        },
        get: jest.fn().mockReturnValue({ add: jest.fn() }),
      } as any;

      await register({ strapi });

      expect(sharp.cache).toHaveBeenCalledWith(false);
      expect(sharp.concurrency).toHaveBeenCalledWith(1);
    });

    test('forwards plugin::upload sharp.cache and sharp.concurrency to sharp', async () => {
      const registerRoute = jest.fn();

      global.strapi = {
        dirs: { app: { root: process.cwd() }, static: { public: join(process.cwd(), 'public') } },
        plugins: { upload: {} },
        db: { migrations: { providers: { internal: { register: jest.fn() } } } },
        server: { app: { on: jest.fn() }, routes: registerRoute },
        admin: { services: { permission: { actionProvider: { registerMany: jest.fn() } } } },
        config: {
          get: jest
            .fn()
            .mockReturnValue({ provider: 'local', sharp: { cache: true, concurrency: 4 } }),
          set: jest.fn(),
        },
        get: jest.fn().mockReturnValue({ add: jest.fn() }),
      } as any;

      await register({ strapi });

      expect(sharp.cache).toHaveBeenCalledWith(true);
      expect(sharp.concurrency).toHaveBeenCalledWith(4);
    });
  });

  describe('base provider checkFileSize', () => {
    test('puts the code and the limit in the error details', async () => {
      const plugin: { provider?: any } = {};

      global.strapi = {
        dirs: { app: { root: process.cwd() }, static: { public: join(process.cwd(), 'public') } },
        plugins: { upload: plugin },
        db: { migrations: { providers: { internal: { register: jest.fn() } } } },
        server: { app: { on: jest.fn() }, routes: jest.fn() },
        admin: { services: { permission: { actionProvider: { registerMany: jest.fn() } } } },
        config: {
          get: jest.fn().mockReturnValue({ provider: 'local' }),
          set: jest.fn(),
        },
        get: jest.fn().mockReturnValue({ add: jest.fn() }),
      } as any;

      await register({ strapi });

      expect(() =>
        plugin.provider.checkFileSize(
          { originalFilename: 'big.png', size: 2000 },
          { sizeLimit: 1000000 }
        )
      ).toThrow(
        expect.objectContaining({
          name: 'PayloadTooLargeError',
          message: 'big.png exceeds size limit of 1 MB.',
          details: { code: 'SizeLimitExceeded', limit: 1000000 },
        })
      );
    });
  });

  describe('size limit mismatch warning', () => {
    test('warns at register when sizeLimit is higher than the body parser limit', async () => {
      const warn = jest.fn();
      const configByPath: Record<string, unknown> = {
        'plugin::upload': { provider: 'local', sizeLimit: 500 * 1000 * 1000 },
        middlewares: [
          { name: 'strapi::body', config: { formidable: { maxFileSize: 250 * 1000 * 1000 } } },
        ],
      };

      global.strapi = {
        dirs: { app: { root: process.cwd() }, static: { public: join(process.cwd(), 'public') } },
        plugins: { upload: {} },
        db: { migrations: { providers: { internal: { register: jest.fn() } } } },
        server: { app: { on: jest.fn() }, routes: jest.fn() },
        admin: { services: { permission: { actionProvider: { registerMany: jest.fn() } } } },
        config: {
          get: jest.fn((path: string) => configByPath[path]),
          set: jest.fn(),
        },
        log: { warn },
        get: jest.fn().mockReturnValue({ add: jest.fn() }),
      } as any;

      await register({ strapi });

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('upload.config.sizeLimit is 500 MB');
    });
  });

  describe('plugin::upload config', () => {
    test('null/undefined plugin::upload: register runs, sharp cache and concurrency use defaults', async () => {
      for (const uploadFromConfig of [null, undefined]) {
        const registerRoute = jest.fn();
        (sharp.cache as jest.Mock).mockClear();
        (sharp.concurrency as jest.Mock).mockClear();

        global.strapi = {
          dirs: { app: { root: process.cwd() }, static: { public: join(process.cwd(), 'public') } },
          plugins: { upload: {} },
          db: { migrations: { providers: { internal: { register: jest.fn() } } } },
          server: { app: { on: jest.fn() }, routes: registerRoute },
          admin: { services: { permission: { actionProvider: { registerMany: jest.fn() } } } },
          config: {
            get: jest.fn().mockReturnValue(uploadFromConfig as any),
            set: jest.fn(),
          },
          get: jest.fn().mockReturnValue({ add: jest.fn() }),
        } as any;

        await expect(register({ strapi })).resolves.toBeUndefined();

        expect(sharp.cache).toHaveBeenCalledWith(false);
        expect(sharp.concurrency).toHaveBeenCalledWith(1);
      }
    });
  });

  describe('provider methods', () => {
    test('a method the provider declares as undefined is not exposed as a function', async () => {
      const emitWarning = jest.spyOn(process, 'emitWarning').mockImplementation(() => {});
      global.strapi = createStrapiMock({ provider: 'upload-only-with-undefined-stream' });

      await register({ strapi });

      // The upload service falls back on `upload` with a buffer instead of crashing.
      const file = {
        hash: 'file_hash',
        ext: '.png',
        mime: 'image/png',
        getStream: () => Readable.from([Buffer.from('content')]),
      } as any;
      await createProviderService({ strapi }).upload(file);

      expect(uploadOnlyUpload).toHaveBeenCalledTimes(1);
      expect(uploadedContents).toEqual(['content']);

      const provider = strapi.plugin('upload').provider;
      expect(provider.uploadStream).toBeUndefined();
      expect(provider.upload).toEqual(expect.any(Function));

      emitWarning.mockRestore();
    });
  });

  describe('provider name', () => {
    test('a configured name in another case resolves the package, and files store the module name', async () => {
      // Resolved as `@strapi/provider-upload-local`: register lowercases the configured name.
      global.strapi = createStrapiMock({ provider: 'Local' });

      await register({ strapi });

      expect(strapi.plugin('upload').provider.name).toBe('local');
      expect(getProviderName(strapi)).toBe('local');

      // Files uploaded before store the configured string, new ones the module name: both match.
      expect(isProviderFile(strapi, { provider: 'Local' })).toBe(true);
      expect(isProviderFile(strapi, { provider: 'local' })).toBe(true);
      expect(isProviderFile(strapi, { provider: 'aws-s3' })).toBe(false);
    });

    test('a module without a name keeps the configured name', async () => {
      // This module has no `uploadStream`, which register warns about.
      const emitWarning = jest.spyOn(process, 'emitWarning').mockImplementation(() => {});
      global.strapi = createStrapiMock({ provider: 'upload-only-with-undefined-stream' });

      await register({ strapi });

      expect(getProviderName(strapi)).toBe('upload-only-with-undefined-stream');
      expect(isProviderFile(strapi, { provider: 'upload-only-with-undefined-stream' })).toBe(true);

      emitWarning.mockRestore();
    });
  });
});
