import {
  createLocalStrapiDestinationProvider,
  createLocalStrapiSourceProvider,
} from '../../strapi/providers';
import { areLifecyclesHeld, disableLifecycles } from '../lifecycles';

const createStrapi = () => {
  const lifecycles = { enable: jest.fn(), disable: jest.fn() };

  return { db: { lifecycles }, destroy: jest.fn() } as any;
};

describe('disableLifecycles', () => {
  test('disables on the first hold and enables only when the last hold is released', () => {
    const strapi = createStrapi();
    const { enable, disable } = strapi.db.lifecycles;

    const releasePush = disableLifecycles(strapi);
    const releasePull = disableLifecycles(strapi);

    expect(disable).toHaveBeenCalledTimes(1);
    expect(areLifecyclesHeld(strapi)).toBe(true);

    // The first transfer to finish must not turn the lifecycles back on for the other one.
    releasePull();
    expect(enable).not.toHaveBeenCalled();
    expect(areLifecyclesHeld(strapi)).toBe(true);

    releasePush();
    expect(enable).toHaveBeenCalledTimes(1);
    expect(areLifecyclesHeld(strapi)).toBe(false);
  });

  test('releasing the same hold twice does not release another hold', () => {
    const strapi = createStrapi();
    const { enable } = strapi.db.lifecycles;

    const releaseFirst = disableLifecycles(strapi);
    const releaseSecond = disableLifecycles(strapi);

    releaseFirst();
    releaseFirst();
    expect(enable).not.toHaveBeenCalled();

    releaseSecond();
    expect(enable).toHaveBeenCalledTimes(1);
  });

  test('counts holds per Strapi instance', () => {
    const one = createStrapi();
    const two = createStrapi();

    const releaseOne = disableLifecycles(one);
    const releaseTwo = disableLifecycles(two);

    releaseOne();
    expect(one.db.lifecycles.enable).toHaveBeenCalledTimes(1);
    expect(two.db.lifecycles.enable).not.toHaveBeenCalled();

    releaseTwo();
    expect(two.db.lifecycles.enable).toHaveBeenCalledTimes(1);
  });

  test('disables again after all holds were released', () => {
    const strapi = createStrapi();
    const { disable } = strapi.db.lifecycles;

    disableLifecycles(strapi)();
    disableLifecycles(strapi);

    expect(disable).toHaveBeenCalledTimes(2);
    expect(areLifecyclesHeld(strapi)).toBe(true);
  });
});

describe('local source provider lifecycle hold', () => {
  test('closing the provider twice releases only its own hold', async () => {
    const strapi = createStrapi();
    const { enable } = strapi.db.lifecycles;
    const releaseSocket = disableLifecycles(strapi);
    const provider = createLocalStrapiSourceProvider({
      autoDestroy: false,
      getStrapi: () => strapi,
    });

    await provider.bootstrap();
    await provider.close();
    await provider.close();

    expect(enable).not.toHaveBeenCalled();
    expect(areLifecyclesHeld(strapi)).toBe(true);

    releaseSocket();
    expect(enable).toHaveBeenCalledTimes(1);
  });

  test('closing a provider that never bootstrapped does not enable the lifecycles', async () => {
    const strapi = createStrapi();
    const releaseSocket = disableLifecycles(strapi);
    const provider = createLocalStrapiSourceProvider({
      autoDestroy: false,
      getStrapi: () => strapi,
    });

    provider.strapi = strapi;
    await provider.close();

    expect(strapi.db.lifecycles.enable).not.toHaveBeenCalled();
    releaseSocket();
  });

  test('bootstrapping twice still leaves a single hold to release', async () => {
    const strapi = createStrapi();
    const provider = createLocalStrapiSourceProvider({
      autoDestroy: false,
      getStrapi: () => strapi,
    });

    await provider.bootstrap();
    await provider.bootstrap();
    await provider.close();

    expect(strapi.db.lifecycles.enable).toHaveBeenCalledTimes(1);
    expect(areLifecyclesHeld(strapi)).toBe(false);
  });
});

describe('local destination provider lifecycle hold', () => {
  const createDestinationStrapi = () => {
    const strapi = createStrapi();
    strapi.db.transaction = jest.fn(() => new Promise<never>(() => {}));

    return strapi;
  };

  const createProvider = (strapi: any) =>
    createLocalStrapiDestinationProvider({
      autoDestroy: false,
      getStrapi: async () => strapi,
      strategy: 'restore',
      restore: {},
    });

  test('bootstrapping twice still leaves a single hold to release', async () => {
    const strapi = createDestinationStrapi();
    const provider = createProvider(strapi);

    await provider.bootstrap();
    await provider.bootstrap();
    provider.transaction = { end: () => true } as any;
    await provider.close();

    expect(strapi.db.lifecycles.enable).toHaveBeenCalledTimes(1);
    expect(areLifecyclesHeld(strapi)).toBe(false);
  });

  test('releases its hold when close() finds no Strapi instance', async () => {
    const strapi = createDestinationStrapi();
    const provider = createProvider(strapi);

    await provider.bootstrap();
    provider.strapi = undefined;

    await expect(provider.close()).rejects.toThrow('Strapi instance not found');
    expect(strapi.db.lifecycles.enable).toHaveBeenCalledTimes(1);
    expect(areLifecyclesHeld(strapi)).toBe(false);
  });
});
