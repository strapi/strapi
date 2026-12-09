import '@strapi/types';

/** An SSO provider, keyed by its `uid` in the registry. */
type SSOProvider = { uid: string; [key: string]: unknown };

/** The map with the methods the factory adds to it: its declaration is a plain `Map<any, any>`. */
export type ProviderRegistry = Map<string, SSOProvider> & {
  register(provider: SSOProvider): void;
  registerMany(providers: SSOProvider[]): void;
  getAll(): SSOProvider[];
};

export default () => {
  const registry = new Map();

  Object.assign(registry, {
    register(provider: unknown) {
      if (strapi.isLoaded) {
        throw new Error(`You can't register new provider after the bootstrap`);
      }

      // TODO
      // @ts-expect-error check map types
      this.set(provider.uid, provider);
    },

    registerMany(providers: unknown[]) {
      providers.forEach((provider) => {
        this.register(provider);
      });
    },

    getAll(): unknown[] {
      // TODO
      // @ts-expect-error check map types
      return Array.from(this.values());
    },
  });

  return registry;
};
