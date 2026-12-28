import path from 'node:path';

import type { InlineConfig, UserConfig } from 'vite';

import { getUserConfig } from '../core/config';
import { ADMIN_VITE_DEDUPE_MODULES } from '../core/admin-vite-alias-modules';
import {
  buildAdminViteResolveAliases,
  getResolvableSingletonModules,
} from '../core/admin-vite-aliases';
import { collectAdminOptimizeDepsExclude } from '../core/admin-vite-optimize-exclude';
import { isDesignSystemLinked } from '../core/linked-packages';
import { loadStrapiMonorepo } from '../core/monorepo';
import { getMonorepoAliases } from '../core/aliases';
import type { BuildContext } from '../create-build-context';
import { buildFilesPlugin } from './plugins';
import {
  getSharedModuleInputs,
  isSharedModulesEnabled,
  sharedModulesPlugin,
} from './shared-modules';

const resolveBaseConfig = async (ctx: BuildContext): Promise<InlineConfig> => {
  const { default: browserslistToEsbuild } = await import('browserslist-to-esbuild');
  const target = browserslistToEsbuild(ctx.target);
  const isMonorepoExampleApp = (ctx.strapi as any).internal_config?.uuid === 'getstarted';
  const designSystemLinked = isDesignSystemLinked();
  const pluginOptimizeDepsExclude = await collectAdminOptimizeDepsExclude(ctx.cwd, ctx.plugins);
  const optimizeDepsExclude = [
    ...(designSystemLinked ? ['@strapi/design-system'] : []),
    ...pluginOptimizeDepsExclude,
  ];

  // Imported dynamically so this file's CJS build resolves Vite's ESM Node API instead of
  // its CJS entry, which emits "The CJS build of Vite's Node API is deprecated".
  // https://vite.dev/guide/troubleshooting.html#vite-cjs-node-api-deprecated
  // POC hack: STRAPI_VITE_REACT=swc keeps @vitejs/plugin-react-swc, the default is
  // @vitejs/plugin-react 6, which uses Oxc (built into Vite 8) for JSX and React Refresh
  const { default: react } =
    process.env.STRAPI_VITE_REACT === 'swc'
      ? await import('@vitejs/plugin-react-swc')
      : await import('@vitejs/plugin-react');
  // Imported dynamically, because the CJS build turns a static import into a require() of an
  // ESM-only package, which Node before 22.12 cannot load
  const { default: tailwindcss } = await import('@tailwindcss/vite');

  return {
    root: ctx.cwd,
    base: ctx.basePath,
    // Public files are served by the strapi::public middleware at runtime, so they do not need to
    // be copied into the admin build output.
    publicDir: false,
    build: {
      emptyOutDir: false, // Rely on CLI to do this
      outDir: ctx.distDir,
      target,
    },
    cacheDir: 'node_modules/.strapi/vite',
    configFile: false,
    define: {
      process: {},
      'process.env': JSON.stringify(ctx.env),
    },
    envPrefix: 'STRAPI_ADMIN_',
    optimizeDeps: {
      // Contract (#26964, #26944, #27014):
      // - CJS packages imported by @strapi/admin MUST be in optimizeDeps.include (invariant, lodash, …).
      // - The admin entry host (@strapi/strapi) MUST NOT be in optimizeDeps.exclude.
      // When design-system is linked (portal:, file:, yarn link), exclude from pre-bundling
      // so changes are reflected without clearing node_modules/.strapi/vite cache.
      // Also skip allowlisted / opt-in pre-built ESM plugin UI kits (see collectAdminOptimizeDepsExclude).
      ...(optimizeDepsExclude.length > 0 && { exclude: optimizeDepsExclude }),
      include: [
        // pre-bundle React dependencies to avoid React duplicates,
        // even if React dependencies are not direct dependencies
        // https://react.dev/warnings/invalid-hook-call-warning#duplicate-react
        'react',
        `react/jsx-runtime`,
        'react-dom/client',
        'styled-components',
        'react-router-dom',
        // Admin + RTK Query share react-redux context; pre-bundle so dev chunks cannot load a
        // second copy (avoids "could not find react-redux context value" after upgrades / hoisting).
        'react-redux',
        '@reduxjs/toolkit',
        // Pre-bundle design-system so plugin custom field chunks (dynamic imports) resolve
        // to the same instance as the main app. Otherwise TooltipProvider/DesignSystemProvider
        // context from the root is not seen by components in plugin chunks.
        // Omit when linked so local changes are picked up (see exclude above)
        ...(!designSystemLinked ? ['@strapi/design-system'] : []),
        '@radix-ui/react-tooltip',
        // CJS-only; required for @strapi/admin in dev (#26944, #26964, #27014).
        'lodash',
        'invariant',
        // UMD; without pre-bundling plugin chunks get empty namespace → "Prism is not defined" (#26964).
        'prismjs',
        // Do NOT add `prismjs/components/*.js` to include. #26978 prebundled every language for
        // all apps; combined with #27014's optimizeDeps contract, Vite evaluates those chunks in
        // reverse import order so parents (e.g. basic before vbnet) load too late →
        // `Cannot set properties of undefined (setting 'comment')` and a blank admin in develop.
        // Keep `prismjs` only; let language components load as normal ESM side-effect imports.
        // CodeMirror must be a single instance across design-system, lang-json and uiw or the
        // JSON custom field crashes on instanceof checks. Pre-bundle for every build — dev and
        // production — not only monorepo examples. Use the resolvable subset so include stays in
        // lockstep with resolve.alias (an unresolvable singleton must not be forced into pre-bundling).
        ...getResolvableSingletonModules(),
        /**
         * Pre-bundle other dependencies that would otherwise cause a page reload when imported.
         * See "performance" section: https://vite.dev/guide/dep-pre-bundling.html#the-why
         * Only include dependencies for our internal example apps, otherwise it will break
         * real user apps that may not have those dependencies.
         */
        ...(isMonorepoExampleApp
          ? [
              '@dnd-kit/core',
              '@dnd-kit/sortable',
              '@dnd-kit/utilities',
              '@dnd-kit/modifiers',
              '@radix-ui/react-toolbar',
              'codemirror5',
              'codemirror5/addon/display/placeholder',
              'date-fns-tz',
              'date-fns/format',
              'date-fns/formatISO',
              'highlight.js',
              'lodash/capitalize',
              'lodash/groupBy',
              'lodash/has',
              'lodash/isNil',
              'lodash/locale',
              'lodash/mapValues',
              'lodash/pull',
              'lodash/size',
              'lodash/sortBy',
              'lodash/tail',
              'lodash/toLower',
              'lodash/toNumber',
              'lodash/toString',
              'lodash/truncate',
              'lodash/uniq',
              'lodash/upperFirst',
              'markdown-it',
              'markdown-it-abbr',
              'markdown-it-container',
              'markdown-it-deflist',
              'markdown-it-emoji',
              'markdown-it-footnote',
              'markdown-it-ins',
              'markdown-it-mark',
              'markdown-it-sub',
              'markdown-it-sup',
              'react-colorful',
              'react-dnd-html5-backend',
              'react-window',
              'semver',
              'semver/functions/lt',
              'semver/functions/valid',
              'slate',
              'slate-history',
              'slate-react',
              'motion',
            ]
          : []),
      ],
    },
    resolve: {
      // https://react.dev/warnings/invalid-hook-call-warning#duplicate-react
      // Include design-system so plugin chunks use the same instance and inherit root context
      dedupe: [...ADMIN_VITE_DEDUPE_MODULES],
      // Explicit aliases ensure resolution under pnpm's strict dependency isolation,
      // where packages imported by plugins may not be resolvable from plugin chunks
      alias: buildAdminViteResolveAliases(),
    },
    plugins: [tailwindcss(), react(), buildFilesPlugin(ctx)],
  };
};

const resolveProductionConfig = async (ctx: BuildContext): Promise<InlineConfig> => {
  const {
    options: { minify, sourcemap },
  } = ctx;

  const baseConfig = await resolveBaseConfig(ctx);
  const shareModules = isSharedModulesEnabled();

  return {
    ...baseConfig,
    ...(shareModules && {
      // The shared modules plugin edits the html, so it runs before the build-files plugin moves it
      plugins: [sharedModulesPlugin(ctx), ...(baseConfig.plugins ?? [])],
    }),
    logLevel: (process.env.STRAPI_VITE_LOG_LEVEL as 'info' | undefined) ?? 'silent',
    mode: 'production',
    build: {
      ...baseConfig.build,
      assetsDir: '',
      minify,
      sourcemap,
      rollupOptions: {
        input: {
          strapi: path.join(ctx.runtimeDir, 'index.html'),
          ...(shareModules && getSharedModuleInputs()),
        },
        output: {
          // Rolldown wraps CommonJS modules (prismjs) in lazy initialisers but runs plain scripts
          // (prismjs/components/*) where their chunk loads. When the chunk graph changes, a
          // language component can run before prismjs defines the Prism global. Keep every
          // module in import order. POC: STRAPI_VITE_STRICT_ORDER=0 turns it off
          strictExecutionOrder: process.env.STRAPI_VITE_STRICT_ORDER !== '0',
        },
        // Keep the exports of the shared module entries: plugins import them
        ...(shareModules && { preserveEntrySignatures: 'exports-only' as const }),
      },
    },
  };
};

const resolveDevelopmentConfig = async (ctx: BuildContext): Promise<InlineConfig> => {
  const monorepo = await loadStrapiMonorepo(ctx.cwd);
  const baseConfig = await resolveBaseConfig(ctx);

  return {
    ...baseConfig,
    mode: 'development',
    resolve: {
      ...baseConfig.resolve,
      alias: {
        ...baseConfig.resolve?.alias,
        ...getMonorepoAliases({ monorepo }),
      },
    },
    server: {
      cors: false,
      /**
       * In middleware mode Strapi forwards the browser Host from reverse proxies (nginx, Traefik).
       * Vite 5+ blocks unknown hosts unless explicitly allowed (#23491).
       */
      allowedHosts: true,
      middlewareMode: true,
      open: ctx.options.open,
      hmr: {
        overlay: false,
        /**
         * Use Strapi's http.Server so HMR websockets reuse the app's listen port. A separate listener
         * plus clientPort pushes browsers toward host:5173-style URLs that fail behind proxies that
         * only expose the Strapi server port (#23491, #23008).
         */
        server: ctx.strapi.server.httpServer,
      },
    },
    appType: 'custom',
    // POC hack: STRAPI_VITE_BUNDLED_DEV=1 tries Vite 8's experimental full bundle mode in dev
    ...(process.env.STRAPI_VITE_BUNDLED_DEV === '1' && {
      experimental: { bundledDev: true },
      build: {
        ...baseConfig.build,
        rolldownOptions: { input: { strapi: path.join(ctx.runtimeDir, 'index.html') } },
      },
    }),
  };
};

const USER_CONFIGS = ['vite.config.js', 'vite.config.mjs', 'vite.config.ts', 'vite.config.mts'];

type UserViteConfig = (config: UserConfig) => UserConfig;

const mergeConfigWithUserConfig = async (config: InlineConfig, ctx: BuildContext) => {
  const userConfig = await getUserConfig<UserViteConfig>(USER_CONFIGS, ctx);

  if (userConfig) {
    return userConfig(config);
  }

  return config;
};

export { mergeConfigWithUserConfig, resolveProductionConfig, resolveDevelopmentConfig };
