/**
 * POC (runtime-loaded plugins): expose the modules the admin shares with plugins as entry chunks
 * of the admin build, and map their bare specifiers to those chunks with an import map in
 * index.html. A plugin built in library mode with these modules external then imports the same
 * instances as the admin (one React, one styled-components theme, one router, one intl context).
 *
 * Turned on with STRAPI_ADMIN_SHARED_MODULES=1, production build only.
 */
import { createRequire } from 'node:module';
import path from 'node:path';

import type { Plugin } from 'vite';

import type { BuildContext } from '../create-build-context';

interface SharedModule {
  /** Bare specifier a plugin imports */
  id: string;
  /**
   * CommonJS modules: Rolldown cannot list their exports statically, so the wrapper reads the
   * names in Node and re-exports each one
   */
  cjs?: boolean;
  /** ESM modules with a default export to re-export */
  hasDefault?: boolean;
}

/** The runtime contract: what the admin provides to a runtime-loaded plugin */
const SHARED_MODULES: SharedModule[] = [
  { id: 'react', cjs: true },
  { id: 'react/jsx-runtime', cjs: true },
  { id: 'react-dom', cjs: true },
  { id: 'react-dom/client', cjs: true },
  { id: 'react-router-dom' },
  { id: 'styled-components', hasDefault: true },
  { id: 'react-intl' },
  { id: '@strapi/design-system' },
  { id: '@strapi/icons' },
  { id: '@strapi/strapi/admin' },
  { id: '@strapi/admin/strapi-admin' },
];

const VIRTUAL_PREFIX = '\0strapi-shared:';

// Flat names: the admin server serves the build folder without sub-folders (serve-admin-panel.ts)
const toEntryName = (id: string) => `shared-${id.replace(/^@/, '').replace(/\//g, '__')}`;

const isSharedModulesEnabled = () => process.env.STRAPI_ADMIN_SHARED_MODULES === '1';

/** The build inputs to add next to the admin html */
const getSharedModuleInputs = (): Record<string, string> =>
  Object.fromEntries(SHARED_MODULES.map(({ id }) => [toEntryName(id), `${VIRTUAL_PREFIX}${id}`]));

const sharedModulesPlugin = (
  ctx: Pick<BuildContext, 'cwd' | 'basePath' | 'runtimeDir'>
): Plugin => {
  const requireFromApp = createRequire(path.join(ctx.cwd, 'package.json'));
  const htmlKey = path
    .relative(ctx.cwd, path.join(ctx.runtimeDir, 'index.html'))
    .split(path.sep)
    .join('/');

  return {
    name: 'strapi/server/shared-modules',
    apply: 'build',
    enforce: 'post',
    resolveId(id) {
      return id.startsWith(VIRTUAL_PREFIX) ? id : null;
    },
    load(id) {
      if (!id.startsWith(VIRTUAL_PREFIX)) {
        return null;
      }

      const shared = SHARED_MODULES.find((m) => `${VIRTUAL_PREFIX}${m.id}` === id)!;

      if (shared.cjs) {
        const names = Object.keys(requireFromApp(shared.id)).filter(
          (name) => name !== 'default' && /^[A-Za-z_$][\w$]*$/.test(name)
        );

        return {
          code: [
            `import m from ${JSON.stringify(shared.id)};`,
            'export default m;',
            `export const { ${names.join(', ')} } = m;`,
          ].join('\n'),
          moduleType: 'js',
        };
      }

      return {
        code: [
          `export * from ${JSON.stringify(shared.id)};`,
          shared.hasDefault ? `export { default } from ${JSON.stringify(shared.id)};` : '',
        ].join('\n'),
        moduleType: 'js',
      };
    },
    generateBundle(_options, bundle) {
      const base = ctx.basePath.replace(/\/?$/, '/');
      const imports: Record<string, string> = {};

      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk' && output.facadeModuleId?.startsWith(VIRTUAL_PREFIX)) {
          imports[output.facadeModuleId.slice(VIRTUAL_PREFIX.length)] = `${base}${output.fileName}`;
        }
      }

      const html = bundle[htmlKey];

      if (html?.type !== 'asset') {
        throw new Error(
          `Cannot add the shared modules import map: ${htmlKey} is not in the bundle`
        );
      }

      // The import map must come before the first module script
      html.source = String(html.source).replace(
        '<head>',
        `<head>\n<script type="importmap">${JSON.stringify({ imports })}</script>`
      );
    },
  };
};

export {
  getSharedModuleInputs,
  isSharedModulesEnabled,
  sharedModulesPlugin,
  SHARED_MODULES,
  toEntryName,
};
