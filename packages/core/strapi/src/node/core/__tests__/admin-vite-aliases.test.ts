import fs from 'node:fs';
import path from 'node:path';

import readPkgUp from 'read-pkg-up';

import {
  ADMIN_PINNED_ALIAS_MODULES,
  ADMIN_VITE_ALIAS_MODULES,
  ADMIN_VITE_DEDUPE_MODULES,
  ADMIN_VITE_DEDUPE_ONLY_MODULES,
  ADMIN_VITE_SINGLETON_MODULES,
} from '../admin-vite-alias-modules';
import {
  buildAdminViteResolveAliases,
  getStrapiAdminEntries,
  getSubpathEntries,
} from '../admin-vite-aliases';
import { getModulePath, getModulePathFrom, getPackageDir } from '../resolve-module';

/** CJS/UMD deps on optimizeDeps.include must stay aliased for pnpm (#27014). */
const PNPM_OPTIMIZE_ALIAS_MODULES = ['invariant', 'prismjs', 'lodash'] as const;

/**
 * react-dnd keeps its DndContext in module scope and is declared by both @strapi/admin and
 * @strapi/content-manager, so it must be deduped rather than left to npm hoisting — otherwise
 * the Content Manager mounts against a second, empty context (#22392, #22792).
 */
const DND_SINGLETON_MODULES = ['react-dnd', 'react-dnd-html5-backend'] as const;

/**
 * react-query keeps its QueryClient on a module-scope context. @strapi/admin mounts the only
 * QueryClientProvider, while @strapi/content-manager, @strapi/content-releases,
 * @strapi/content-type-builder, @strapi/email, @strapi/upload, @strapi/plugin-i18n and
 * @strapi/plugin-users-permissions each declare react-query themselves — so it must be deduped
 * rather than left to npm hoisting, or the Media Library mounts against an empty context
 * (#23758, #24865).
 */
const QUERY_SINGLETON_MODULES = ['react-query'] as const;

/**
 * Radix keeps the state shared by open overlays in module scope. A menu and the dialog it opens
 * must load the same copies, or the body keeps `pointer-events: none` after the dialog closes
 * (#28531).
 */
const RADIX_OVERLAY_SINGLETON_MODULES = [
  '@radix-ui/react-dismissable-layer',
  '@radix-ui/react-focus-scope',
  '@radix-ui/react-focus-guards',
] as const;

/**
 * resolve.dedupe forces resolution from the app root, so only packages the app itself declares
 * may be deduped. These two are @strapi/admin dependencies: under pnpm's strict isolation they
 * have no top-level node_modules entry, so deduping them would turn a working (if duplicated)
 * local-plugin import into an unresolved one. Aliasing the package directory is not an option
 * either — resolve.alias bypasses their exports map (@strapi/icons publishes ./symbols).
 */
const PNPM_UNSAFE_DEDUPE_MODULES = ['@strapi/icons', 'react-intl'] as const;

describe('ADMIN_VITE_ALIAS_MODULES contract', () => {
  it.each(PNPM_OPTIMIZE_ALIAS_MODULES)(
    'includes %s for pnpm optimizeDeps.include resolution (#27014)',
    (mod) => {
      expect(ADMIN_VITE_ALIAS_MODULES).toContain(mod);
    }
  );

  it('pins invariant alongside other @strapi/admin dependency versions', () => {
    expect(ADMIN_PINNED_ALIAS_MODULES).toContain('invariant');
  });

  it('dedupes react-dnd so the admin DndProvider and content-manager share one context (#22392)', () => {
    for (const mod of DND_SINGLETON_MODULES) {
      expect(ADMIN_VITE_DEDUPE_MODULES).toContain(mod);
    }
  });

  it('dedupes react-query so the admin QueryClientProvider and upload share one context (#23758)', () => {
    for (const mod of QUERY_SINGLETON_MODULES) {
      expect(ADMIN_VITE_DEDUPE_MODULES).toContain(mod);
    }
  });

  it('pins react-query alongside other @strapi/admin dependency versions', () => {
    expect(ADMIN_PINNED_ALIAS_MODULES).toContain('react-query');
  });
});

/**
 * A local plugin is imported by relative path, so Rollup resolves the bare specifiers in its
 * built output from the plugin's own node_modules. Without dedupe, each local plugin drags a
 * second copy of the admin application into the build graph and `strapi build` OOMs (#22946).
 */
describe('ADMIN_VITE_DEDUPE_ONLY_MODULES contract (#22946)', () => {
  it.each(ADMIN_VITE_DEDUPE_ONLY_MODULES)('dedupes %s for local plugin resolution', (mod) => {
    expect(ADMIN_VITE_DEDUPE_MODULES).toContain(mod);
  });

  it('dedupes @strapi/strapi, the head of the local-plugin dependency chain', () => {
    // @strapi/admin and the core plugins are reached *through* @strapi/strapi, so deduping it
    // collapses them too — deduping @strapi/admin alone leaves most of the duplication behind.
    expect(ADMIN_VITE_DEDUPE_ONLY_MODULES).toContain('@strapi/strapi');
  });

  it.each(ADMIN_VITE_DEDUPE_ONLY_MODULES)(
    'keeps %s out of the alias list — aliasing bypasses its exports map and breaks the build',
    (mod) => {
      expect(ADMIN_VITE_ALIAS_MODULES).not.toContain(mod);
    }
  );

  it.each(PNPM_UNSAFE_DEDUPE_MODULES)(
    'keeps %s out of the dedupe list — it is not an app dependency',
    (mod) => {
      expect(ADMIN_VITE_DEDUPE_MODULES).not.toContain(mod);
      expect(ADMIN_VITE_ALIAS_MODULES).not.toContain(mod);
    }
  );

  it('does not overlap the singleton modules', () => {
    for (const mod of ADMIN_VITE_DEDUPE_ONLY_MODULES) {
      expect(ADMIN_VITE_SINGLETON_MODULES).not.toContain(mod);
    }
  });

  it('produces a dedupe list with no duplicate entries', () => {
    expect([...new Set(ADMIN_VITE_DEDUPE_MODULES)]).toHaveLength(ADMIN_VITE_DEDUPE_MODULES.length);
  });
});

describe('buildAdminViteResolveAliases', () => {
  it('returns a plain object, so a custom vite.config can spread config.resolve.alias', () => {
    const alias = buildAdminViteResolveAliases();

    expect(Array.isArray(alias)).toBe(false);
    for (const replacement of Object.values(alias)) {
      expect(typeof replacement).toBe('string');
    }
  });

  it('sets an alias for every admin vite alias module via getModulePath', () => {
    const alias = buildAdminViteResolveAliases();

    for (const mod of ADMIN_VITE_ALIAS_MODULES) {
      expect(alias[mod]).toBe(getModulePath(mod));
    }
  });

  it('aliases every singleton from @strapi/design-system', () => {
    const alias = buildAdminViteResolveAliases();

    for (const mod of ADMIN_VITE_SINGLETON_MODULES) {
      expect(alias[mod]).toBe(getModulePathFrom(getModulePath('@strapi/design-system'), mod));
    }
  });

  it.each(RADIX_OVERLAY_SINGLETON_MODULES)(
    'aliases %s to the copy of @strapi/design-system, so menus and dialogs share it (#28531)',
    (mod) => {
      const alias = buildAdminViteResolveAliases();

      expect(alias[mod]).toBe(getModulePathFrom(getModulePath('@strapi/design-system'), mod));
      expect(ADMIN_VITE_DEDUPE_MODULES).toContain(mod);
    }
  );

  it('includes both alias and singleton modules in vite resolve.dedupe', () => {
    for (const mod of ADMIN_VITE_ALIAS_MODULES) {
      expect(ADMIN_VITE_DEDUPE_MODULES).toContain(mod);
    }

    for (const mod of ADMIN_VITE_SINGLETON_MODULES) {
      expect(ADMIN_VITE_DEDUPE_MODULES).toContain(mod);
    }
  });

  it.each(ADMIN_VITE_DEDUPE_ONLY_MODULES)(
    'never aliases %s — resolve.alias would bypass its exports map (#22946)',
    (mod) => {
      const alias = buildAdminViteResolveAliases();

      expect(alias).not.toHaveProperty(mod);
    }
  );

  it.each(ADMIN_PINNED_ALIAS_MODULES)('aliases %s to its own package root', (mod) => {
    const alias = buildAdminViteResolveAliases();
    expect(alias[mod]).toBeDefined();

    const pkg = readPkgUp.sync({ cwd: alias[mod] });

    expect(pkg?.packageJson?.name).toBe(mod);
  });
});

/**
 * npm installs a second @strapi/admin when a plugin's peer range accepts a newer version than the
 * one @strapi/strapi pins. The admin contexts then differ between plugins and the app (#27933).
 */
describe('@strapi/admin aliases (#27933)', () => {
  it('points the browser entries at the copy @strapi/strapi resolves', () => {
    const alias = buildAdminViteResolveAliases();
    const root = getPackageDir('@strapi/admin');

    expect(alias['@strapi/admin/strapi-admin']).toBe(path.join(root, 'dist/admin/index.mjs'));
    expect(alias['@strapi/admin/strapi-admin/ee']).toBe(path.join(root, 'dist/admin/ee.mjs'));
  });

  it('gives no key to the package itself or to its server entries', () => {
    const alias = buildAdminViteResolveAliases();

    expect(alias).not.toHaveProperty('@strapi/admin');
    expect(alias).not.toHaveProperty('@strapi/admin/strapi-server');
  });

  it('puts each subpath key ahead of the key that is a prefix of it', () => {
    const keys = Object.keys(buildAdminViteResolveAliases());

    expect(getStrapiAdminEntries().length).toBeGreaterThan(1);
    expect(keys.indexOf('@strapi/admin/strapi-admin/ee')).toBeLessThan(
      keys.indexOf('@strapi/admin/strapi-admin')
    );
  });
});

/** A string alias key matches the exact importee, or a prefix of it on a slash boundary */
const matches = (key: string, importee: string): boolean =>
  importee === key || importee.startsWith(`${key}/`);

describe('exports subpath aliases', () => {
  it.each(ADMIN_VITE_ALIAS_MODULES)('gives %s a key for every exports subpath', (mod) => {
    const alias = buildAdminViteResolveAliases();

    for (const [key, target] of getSubpathEntries(mod)) {
      expect(alias[key]).toBe(target);
    }
  });

  it.each(ADMIN_VITE_ALIAS_MODULES)('puts every %s subpath key ahead of what shadows it', (mod) => {
    const keys = Object.keys(buildAdminViteResolveAliases());

    for (const [key] of getSubpathEntries(mod)) {
      for (const other of keys.filter((k) => k !== key && matches(k, key))) {
        expect(keys.indexOf(key)).toBeLessThan(keys.indexOf(other));
      }
    }
  });

  it('points every alias at a path that exists on disk', () => {
    const missing = Object.entries(buildAdminViteResolveAliases()).filter(
      ([, target]) => !fs.existsSync(target)
    );

    expect(missing).toEqual([]);
  });
});
