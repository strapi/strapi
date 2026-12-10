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
import { errors } from '@strapi/utils';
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

let mockProviderInstance: Record<string, unknown> | undefined;

jest.mock('@strapi/provider-upload-local', () => ({
  name: 'local',
  init() {
    global.strapi.config.set('middlewares', exampleMiddlewaresConfig);

    return (
      mockProviderInstance ?? {
        uploadStream: jest.fn(),
        upload: jest.fn(),
        delete: jest.fn(),
      }
    );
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

const mockStrapi = (uploadConfig: Record<string, unknown>, uploadPlugin: Record<string, unknown>) =>
  ({
    dirs: { app: { root: process.cwd() }, static: { public: join(process.cwd(), 'public') } },
    plugins: { upload: uploadPlugin },
    db: { migrations: { providers: { internal: { register: jest.fn() } } } },
    server: { app: { on: jest.fn() }, routes: jest.fn() },
    admin: { services: { permission: { actionProvider: { registerMany: jest.fn() } } } },
    config: {
      get: jest.fn().mockReturnValue(uploadConfig),
      set: jest.fn(),
    },
    get: jest.fn().mockReturnValue({ add: jest.fn() }),
  }) as any;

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
      global.strapi = mockStrapi({ provider: 'upload-only-with-undefined-stream' }, {});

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
      global.strapi = mockStrapi({ provider: 'Local' }, {});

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
      global.strapi = mockStrapi({ provider: 'upload-only-with-undefined-stream' }, {});

      await register({ strapi });

      expect(getProviderName(strapi)).toBe('upload-only-with-undefined-stream');
      expect(isProviderFile(strapi, { provider: 'upload-only-with-undefined-stream' })).toBe(true);

      emitWarning.mockRestore();
    });
  });

  describe('provider wrapper', () => {
    const file = { name: 'a.png' } as any;
    const oldFile = { name: 'old.png' } as any;

    const registerWithProvider = async (
      instance: Record<string, unknown>,
      actionOptions: Record<string, unknown> = {}
    ) => {
      mockProviderInstance = instance;
      const uploadPlugin: Record<string, any> = {};
      global.strapi = mockStrapi({ provider: 'local', actionOptions }, uploadPlugin);

      await register({ strapi });

      return uploadPlugin.provider;
    };

    afterEach(() => {
      mockProviderInstance = undefined;
    });

    test.each(['upload', 'uploadStream', 'delete', 'checkFileSize', 'getSignedUrl'])(
      '%s(file, options) defaults options to its actionOptions',
      async (name) => {
        const method = jest.fn().mockReturnValue('result');
        const instance = { upload: jest.fn(), delete: jest.fn(), [name]: method };

        const provider = await registerWithProvider(instance, {
          [name]: { fromConfig: true },
          other: { shouldNotBeUsed: true },
        });

        const result = provider[name](file);
        expect(result).toBeInstanceOf(Promise);
        await expect(result).resolves.toBe('result');
        expect(method).toHaveBeenLastCalledWith(file, { fromConfig: true });
        expect(method.mock.contexts[0]).toBe(instance);

        await provider[name](file, { custom: true });
        expect(method).toHaveBeenLastCalledWith(file, { custom: true });

        await provider[name](file, { custom: true }, 'extra', 1);
        expect(method).toHaveBeenLastCalledWith(file, { custom: true }, 'extra', 1);
      }
    );

    test.each(['replace', 'replaceStream'])(
      '%s(newFile, oldFile, options) defaults options to its actionOptions',
      async (name) => {
        const method = jest.fn().mockReturnValue('result');
        const instance = { upload: jest.fn(), delete: jest.fn(), [name]: method };

        const provider = await registerWithProvider(instance, { [name]: { fromConfig: true } });

        const result = provider[name](file, oldFile);
        expect(result).toBeInstanceOf(Promise);
        await expect(result).resolves.toBe('result');
        expect(method).toHaveBeenLastCalledWith(file, oldFile, { fromConfig: true });
        expect(method.mock.contexts[0]).toBe(instance);

        await provider[name](file, oldFile, { custom: true });
        expect(method).toHaveBeenLastCalledWith(file, oldFile, { custom: true });

        await provider[name](file, oldFile, { custom: true }, 'extra');
        expect(method).toHaveBeenLastCalledWith(file, oldFile, { custom: true }, 'extra');
      }
    );

    test.each(['replace', 'replaceStream'])(
      '%s gets undefined options without an actionOptions entry',
      async (name) => {
        const method = jest.fn();
        const instance = { upload: jest.fn(), delete: jest.fn(), [name]: method };

        const provider = await registerWithProvider(instance, { upload: { fromUpload: true } });

        await provider[name](file, oldFile);
        expect(method).toHaveBeenLastCalledWith(file, oldFile, undefined);
      }
    );

    test.each(['replace', 'replaceStream'])(
      '%s treats a null actionOptions entry or argument as missing',
      async (name) => {
        const method = jest.fn();
        const instance = { upload: jest.fn(), delete: jest.fn(), [name]: method };

        const nullEntry = await registerWithProvider(instance, { [name]: null });
        await nullEntry[name](file, oldFile);
        expect(method).toHaveBeenLastCalledWith(file, oldFile, undefined);

        const withEntry = await registerWithProvider(instance, { [name]: { fromConfig: true } });
        await withEntry[name](file, oldFile, null);
        expect(method).toHaveBeenLastCalledWith(file, oldFile, { fromConfig: true });
      }
    );

    test('isPrivate() is wrapped like the other methods', async () => {
      const isPrivate = jest.fn().mockReturnValue(true);
      const instance = { upload: jest.fn(), delete: jest.fn(), isPrivate };

      const provider = await registerWithProvider(instance, { isPrivate: { fromConfig: true } });

      const result = provider.isPrivate();
      expect(result).toBeInstanceOf(Promise);
      await expect(result).resolves.toBe(true);
      expect(isPrivate).toHaveBeenCalledWith(undefined, { fromConfig: true });
      expect(isPrivate.mock.contexts[0]).toBe(instance);
    });

    test('a sync throw from a wrapped method becomes a rejection', async () => {
      const error = new Error('too large');
      const provider = await registerWithProvider({
        upload: jest.fn(),
        delete: jest.fn(),
        checkFileSize() {
          throw error;
        },
      });

      await expect(provider.checkFileSize(file, { sizeLimit: 1 })).rejects.toBe(error);
    });

    test.each([
      ['delete', { upload: jest.fn() }, 'delete method'],
      [
        'upload and uploadStream',
        { delete: jest.fn() },
        "doesn't implement the uploadStream nor the upload method",
      ],
    ])('a provider without %s fails register', async (_name, instance, message) => {
      await expect(registerWithProvider(instance)).rejects.toThrow(message);
    });

    test('reads contract methods from the prototype of a class-based provider', async () => {
      const upload = jest.fn();
      const del = jest.fn();
      class ClassProvider {
        upload(...args: unknown[]) {
          return upload(this, ...args);
        }

        delete(...args: unknown[]) {
          return del(this, ...args);
        }

        isPrivate() {
          return true;
        }
      }
      const instance = new ClassProvider();

      const provider = await registerWithProvider(instance as any, {
        upload: { fromUpload: true },
        delete: { fromDelete: true },
      });

      await provider.upload(file);
      expect(upload).toHaveBeenCalledWith(instance, file, { fromUpload: true });
      await provider.delete(file);
      expect(del).toHaveBeenCalledWith(instance, file, { fromDelete: true });
      await expect(provider.isPrivate()).resolves.toBe(true);
    });

    test('a provider-specific member set to undefined is absent', async () => {
      const provider = await registerWithProvider({
        upload: jest.fn(),
        delete: jest.fn(),
        helper: undefined,
      });

      expect(provider).not.toHaveProperty('helper');
    });

    test('optional contract methods the provider does not implement stay undefined', async () => {
      const provider = await registerWithProvider({ uploadStream: jest.fn(), delete: jest.fn() });

      expect(provider.upload).toBeUndefined();
      expect(provider.replace).toBeUndefined();
      expect(provider.replaceStream).toBeUndefined();
    });

    test('wraps provider-specific methods like the contract methods', async () => {
      const providerConfig = { bucket: 'b' };
      const uploadIfMatch = jest.fn();
      const getProviderConfig = jest.fn().mockReturnValue(providerConfig);
      const instance = {
        upload: jest.fn(),
        delete: jest.fn(),
        getProviderConfig,
        uploadIfMatch,
        version: 2,
      };

      const provider = await registerWithProvider(instance, {
        uploadIfMatch: { fromConfig: true },
      });

      const result = provider.getProviderConfig();
      expect(result).toBeInstanceOf(Promise);
      await expect(result).resolves.toBe(providerConfig);
      expect(getProviderConfig.mock.contexts[0]).toBe(instance);
      // Data members are not exposed, as functions only are wrapped.
      expect(provider.version).toBeUndefined();

      await provider.uploadIfMatch(file);
      expect(uploadIfMatch).toHaveBeenLastCalledWith(file, { fromConfig: true });
      expect(uploadIfMatch.mock.contexts[0]).toBe(instance);

      // As aws-s3 `uploadIfMatch(file, etag, customParams)`: arguments after the second one are
      // forwarded.
      const customParams = { ACL: 'private' };
      await provider.uploadIfMatch(file, 'etag', customParams);
      expect(uploadIfMatch).toHaveBeenLastCalledWith(file, 'etag', customParams);
    });

    test("wraps the provider's own extend over the base one", async () => {
      const extend = jest.fn();
      const instance = { upload: jest.fn(), delete: jest.fn(), extend };

      const provider = await registerWithProvider(instance, { extend: { fromConfig: true } });

      await expect(provider.extend({ extra: true })).resolves.toBeUndefined();
      expect(extend).toHaveBeenCalledWith({ extra: true }, { fromConfig: true });
      expect(provider.extra).toBeUndefined();
    });

    test('calls the method the provider holds at call time, not the one it had at register', async () => {
      const instance: Record<string, unknown> = {
        upload: jest.fn(),
        delete: jest.fn(),
        replace: jest.fn(),
        isPrivate: () => false,
        helper: jest.fn(),
      };
      const provider = await registerWithProvider(instance, {
        upload: { fromUpload: true },
        replace: { fromReplace: true },
      });

      const late = {
        upload: jest.fn(),
        replace: jest.fn(),
        isPrivate: jest.fn().mockReturnValue(true),
        helper: jest.fn().mockReturnValue('late'),
      };
      Object.assign(instance, late);

      await provider.upload(file);
      expect(late.upload).toHaveBeenCalledWith(file, { fromUpload: true });
      expect(late.upload.mock.contexts[0]).toBe(instance);
      await provider.replace(file, oldFile);
      expect(late.replace).toHaveBeenCalledWith(file, oldFile, { fromReplace: true });
      await expect(provider.isPrivate()).resolves.toBe(true);
      await expect(provider.helper(file)).resolves.toBe('late');
      expect(late.helper).toHaveBeenCalledWith(file, undefined);
      expect(late.helper.mock.contexts[0]).toBe(instance);
    });

    test('provider methods calling this.upload get the raw method, without actionOptions', async () => {
      const upload = jest.fn();
      const provider = await registerWithProvider(
        {
          upload,
          delete: jest.fn(),
          uploadTwice(this: { upload: (f: unknown) => unknown }, f: unknown) {
            return this.upload(f);
          },
        },
        { upload: { fromConfig: true } }
      );

      await provider.uploadTwice(file);

      expect(upload).toHaveBeenCalledWith(file);
    });

    describe('base provider defaults', () => {
      test('isPrivate returns false', async () => {
        const provider = await registerWithProvider({ upload: jest.fn(), delete: jest.fn() });

        expect(provider.isPrivate()).toBe(false);
      });

      test('getSignedUrl returns the file', async () => {
        const provider = await registerWithProvider({ upload: jest.fn(), delete: jest.fn() });

        expect(provider.getSignedUrl(file)).toBe(file);
      });

      test('checkFileSize throws only when the file exceeds sizeLimit', async () => {
        const provider = await registerWithProvider({ upload: jest.fn(), delete: jest.fn() });
        // file.size is in KB, sizeLimit in bytes
        const bigFile = { name: 'big.png', size: 2 } as any;

        expect(() => provider.checkFileSize(bigFile, { sizeLimit: 1000 })).toThrow(
          errors.PayloadTooLargeError
        );
        expect(() => provider.checkFileSize(bigFile, { sizeLimit: 4000 })).not.toThrow();
        expect(() => provider.checkFileSize(bigFile, { sizeLimit: 0 })).not.toThrow();
      });

      test('extend adds properties to the provider', async () => {
        const provider = await registerWithProvider({ upload: jest.fn(), delete: jest.fn() });
        const extra = jest.fn();

        provider.extend({ extra });

        expect(provider.extra).toBe(extra);
      });

      test('apply when the provider declares the method as undefined', async () => {
        const provider = await registerWithProvider({
          upload: jest.fn(),
          delete: jest.fn(),
          isPrivate: undefined,
          checkFileSize: undefined,
          getSignedUrl: undefined,
        });
        const bigFile = { name: 'big.png', size: 2 } as any;

        expect(provider.isPrivate()).toBe(false);
        expect(provider.getSignedUrl(file)).toBe(file);
        expect(() => provider.checkFileSize(bigFile, { sizeLimit: 1000 })).toThrow(
          errors.PayloadTooLargeError
        );
        expect(Object.keys(provider)).not.toContain('isPrivate');
      });

      test('apply when the provider declares the method as null or false', async () => {
        const provider = await registerWithProvider({
          upload: jest.fn(),
          delete: jest.fn(),
          isPrivate: false,
          checkFileSize: null,
          getSignedUrl: null,
        });
        const bigFile = { name: 'big.png', size: 2 } as any;

        expect(provider.isPrivate()).toBe(false);
        expect(provider.getSignedUrl(file)).toBe(file);
        expect(() => provider.checkFileSize(bigFile, { sizeLimit: 1000 })).toThrow(
          errors.PayloadTooLargeError
        );
        expect(Object.keys(provider)).not.toContain('isPrivate');
      });

      test('optional contract methods declared as null stay missing', async () => {
        const provider = await registerWithProvider({
          upload: jest.fn(),
          uploadStream: null,
          delete: jest.fn(),
          replace: false,
          replaceStream: null,
        });

        expect(provider.uploadStream).toBeUndefined();
        expect(provider.replace).toBeUndefined();
        expect(provider.replaceStream).toBeUndefined();
      });
    });
  });
});
