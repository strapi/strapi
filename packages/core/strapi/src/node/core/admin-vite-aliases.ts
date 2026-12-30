import fs from 'node:fs';
import path from 'node:path';

import { exports as resolveExports, type Package } from 'resolve.exports';

import { ADMIN_VITE_ALIAS_MODULES, ADMIN_VITE_SINGLETON_MODULES } from './admin-vite-alias-modules';
import { getModulePath, getModulePathFrom, getPackageDir } from './resolve-module';

/**
 * Vite resolve.alias entries for the admin bundle.
 *
 * Admin alias modules resolve from @strapi/admin's closure. The CodeMirror and Radix singletons
 * resolve from @strapi/design-system's closure (the real consumer), tolerantly: optional/transitive
 * packages that cannot be resolved are skipped rather than crashing the build
 *
 * @internal
 */
export const buildAdminViteResolveAliases = (): Record<string, string> =>
  Object.fromEntries([
    // Longest key first, so no key sits behind a prefix of itself
    ...[
      ...ADMIN_VITE_ALIAS_MODULES.flatMap((mod) => getSubpathEntries(mod)),
      ...getStrapiAdminEntries(),
    ].sort(([a], [b]) => b.length - a.length),
    ...ADMIN_VITE_ALIAS_MODULES.map((mod) => [mod, getModulePath(mod)] as const),
    ...buildSingletonAliasEntries(),
  ]);

/**
 * Alias key and absolute target for each exports subpath a browser build can import
 *
 * The bare key rewrites to a directory. A directory rewrite bypasses the exports map. Thus each
 * subpath needs its own exact key. Wildcards and `./package.json` get no key
 *
 * @internal
 */
export const getSubpathEntries = (
  mod: string,
  root: string = getModulePath(mod)
): Array<readonly [string, string]> => {
  const entries: Array<readonly [string, string]> = [];
  let pkg: Package | null;

  try {
    // JSON.parse returns any, and resolve.exports reads the Package fields
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as Package | null;
  } catch {
    return entries;
  }

  if (!pkg?.exports) {
    return entries;
  }

  for (const subpath of Object.keys(pkg.exports)) {
    if (!subpath.startsWith('./') || subpath.includes('*') || subpath === './package.json') {
      continue;
    }

    try {
      const [target] = resolveExports(pkg, subpath, { browser: true }) ?? [];

      if (target) {
        entries.push([`${mod}${subpath.slice(1)}`, path.join(root, target)] as const);
      }
    } catch {
      // A subpath resolve.exports refuses gets no key
    }
  }

  return entries;
};

/**
 * Aliases for the browser entries of `@strapi/admin`, from the copy `@strapi/strapi` depends on.
 *
 * The admin keeps its React contexts and store in module scope, so a plugin that resolves another
 * copy crashes (#27933). A package manager can install two copies when a plugin has a peer range
 * such as `^5.0.0`. The package has no `.` export, so only the subpaths get a key.
 *
 * @internal
 */
export const getStrapiAdminEntries = (): Array<readonly [string, string]> =>
  getSubpathEntries('@strapi/admin', getPackageDir('@strapi/admin')).filter(([key]) =>
    key.startsWith('@strapi/admin/strapi-admin')
  );

/**
 * Resolve the singleton aliases from @strapi/design-system's closure, skipping any package
 * that cannot be resolved (e.g. optional or transitive CodeMirror packages not installed).
 *
 * The closure is the one of the copy @strapi/admin depends on, which is also the copy the
 * @strapi/design-system alias points at. An app or a plugin that depends on another version can
 * hoist it to the root, next to the older packages it needs.
 *
 * @internal
 */
export const buildSingletonAliasEntries = (): Array<readonly [string, string]> => {
  const entries: Array<readonly [string, string]> = [];
  const designSystemDir = getModulePath('@strapi/design-system');

  for (const mod of ADMIN_VITE_SINGLETON_MODULES) {
    try {
      entries.push([mod, getModulePathFrom(designSystemDir, mod)] as const);
    } catch {
      // Optional/transitive package not resolvable here — skip it rather than
      // throwing, so a missing singleton never breaks the admin build.
    }
  }

  return entries;
};

/**
 * Names of the singletons that actually resolve from @strapi/design-system's closure.
 *
 * Mirrors buildSingletonAliasEntries so optimizeDeps.include stays in lockstep with resolve.alias:
 * a singleton that cannot be aliased must not be forced into pre-bundling either, or Vite chokes
 * on an unresolvable optimizeDeps.include entry.
 *
 * @internal
 */
export const getResolvableSingletonModules = (): string[] =>
  buildSingletonAliasEntries().map(([mod]) => mod);
