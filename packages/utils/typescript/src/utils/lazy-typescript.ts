import type ts from 'typescript';

let lazyTs: typeof ts | undefined;

/**
 * Loads `typescript` on demand.
 *
 * `typescript` is an optional peer dependency so that applications own its version, and JavaScript
 * applications do not need to install it. Loading it at module scope would make the package
 * unusable for them, so only the features that need the compiler call this.
 */
export const getTypeScript = (): typeof ts => {
  if (!lazyTs) {
    lazyTs = require('typescript');
  }

  return lazyTs as typeof ts;
};
