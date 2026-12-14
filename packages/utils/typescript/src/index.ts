export { compile } from './compile';
export * from './utils';

type CompilersModule = typeof import('./compilers');
type GeneratorsModule = typeof import('./generators');

/**
 * The compilers and generators need the optional `typescript` peer dependency. Exposing them
 * through a lazy module lets JavaScript applications import the package without installing it.
 */
const lazyModule = <T extends object>(load: () => T): T =>
  new Proxy({} as T, {
    get(_target, property) {
      return Reflect.get(load(), property);
    },
  });

export const compilers: CompilersModule = lazyModule(
  // eslint-disable-next-line node/no-missing-require
  () => require('./compilers')
);
export const generators: GeneratorsModule = lazyModule(
  // eslint-disable-next-line node/no-missing-require
  () => require('./generators')
);
