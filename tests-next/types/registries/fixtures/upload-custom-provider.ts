// @program settings.d.ts
import { expectTypeOf } from 'expect-type';
import { factories } from '@strapi/strapi';
import type { Core } from '@strapi/strapi';
import type { File, UploadPluginProviderOf } from '@strapi/upload/strapi-server';

// An application writes its provider with `factories.createUploadProvider`, which checks it against
// the provider contract and keeps the members of its own. The module has a `name`, as provider
// modules do; the contract accepts it.
const cdnProvider = factories.createUploadProvider({
  name: 'cdn',
  init(options: { baseUrl: string }) {
    return {
      async uploadStream(file) {
        file.url = `${options.baseUrl}/${file.hash}${file.ext}`;
      },
      async delete() {},
      purge(path: string): boolean {
        return path.startsWith('/');
      },
    };
  },
});

// It declares the provider of that module to call those members.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Strapi {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Registries {
      interface AppPluginProviders {
        upload: UploadPluginProviderOf<typeof cdnProvider>;
      }
    }
  }
}

declare const app: Core.Strapi;
declare const fileRow: File;

const provider = app.plugin('upload').provider;
expectTypeOf(provider.purge('/images')).branded.toEqualTypeOf<Promise<boolean>>();
// @ts-expect-error A wrapped member answers with a promise.
provider.purge('/images') satisfies boolean;
// The package contract still applies.
expectTypeOf(provider.delete(fileRow)).branded.toEqualTypeOf<Promise<unknown>>();
expectTypeOf(provider.isPrivate()).branded.toEqualTypeOf<boolean | Promise<boolean>>();
// @ts-expect-error The application contract has no arbitrary members.
provider.missing();

factories.createUploadProvider({
  name: 'broken',
  // @ts-expect-error A provider implements `delete`.
  init: () => ({ async upload() {} }),
});
