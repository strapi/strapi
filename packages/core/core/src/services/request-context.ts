import { AsyncLocalStorage } from 'async_hooks';
import type { Modules } from '@strapi/types';

type RequestContextStore = Modules.RequestContext.RequestContextStore;

const storage = new AsyncLocalStorage<RequestContextStore>();

const requestCtx = {
  async run<T = void>(store: RequestContextStore, cb: () => Promise<T> | T): Promise<T> {
    return storage.run(store, cb);
  },

  get() {
    return storage.getStore();
  },
};

export default requestCtx;
