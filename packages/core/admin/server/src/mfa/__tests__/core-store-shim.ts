/**
 * A `strapi::core-store` query double for suites written against `strapi.store`: `mfa/admin-store`
 * reads and writes the admin scope by exact key through the query engine, and this answers those
 * calls from whatever `strapi.store({ type: 'core', name: 'admin' })` double the suite installed,
 * looked up at call time (suites replace it per test). The row it returns carries exactly the
 * requested key, and its id is that key, so the suites keep asserting on the `get` / `set` they
 * already spy on.
 */
const ADMIN_PREFIX = 'core_admin_';

type StoreLike = {
  get: (params: { key: string }) => Promise<unknown>;
  set?: (params: { key: string; value: unknown }) => Promise<unknown>;
};

export const coreStoreShim = (strapi: object) => {
  const adminStore = () =>
    ((strapi as { store: unknown }).store as (params: { type: string; name: string }) => StoreLike)(
      {
        type: 'core',
        name: 'admin',
      }
    );
  const keyOf = (fullKey: string) => fullKey.slice(ADMIN_PREFIX.length);

  return {
    async findMany({ where }: { where: { key: string } }) {
      const value = await adminStore().get({ key: keyOf(where.key) });
      if (value === null || value === undefined) {
        return [];
      }
      return [{ id: where.key, key: where.key, value: JSON.stringify(value), type: typeof value }];
    },
    async update({ where, data }: { where: { id: string }; data: { value: string } }) {
      return adminStore().set?.({ key: keyOf(where.id), value: JSON.parse(data.value) });
    },
    async create({ data }: { data: { key: string; value: string } }) {
      return adminStore().set?.({ key: keyOf(data.key), value: JSON.parse(data.value) });
    },
  };
};
