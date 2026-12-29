import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  APPS_DIR,
  buildAdmin,
  cloneApp,
  scaffoldConfig,
  scaffoldDependency,
  type App,
} from '@strapi/tests-shared';

/**
 * How a variant differs from the ui app. Both shape the admin bundle (`strapi build` bakes the
 * feature flags and the plugin list into it), so each variant gets its own admin build.
 */
interface AppVariantDefinition {
  /** Config files to scaffold, for example `{ features: { useLegacyMediaLibrary: true } }`. */
  config?: Record<string, Parameters<typeof scaffoldConfig>[2]>;
  /** Packages of the repo to add to the app's dependencies, for example a plugin. */
  dependencies?: string[];
}

/**
 * The apps a spec file can ask for instead of the default one, with
 * `test.use({ appVariant: 'legacy-media-library' })`. See "Tests that need another app" in the
 * README.
 */
export const APP_VARIANTS = {
  /** The previous Media Library (`USE_LEGACY_MEDIA_LIBRARY=true` in the legacy app template). */
  'legacy-media-library': { config: { features: { useLegacyMediaLibrary: true } } },
  /** The strapi-cloud plugin, which shows the "Deploy now" home widget. */
  'strapi-cloud': { dependencies: ['@strapi/plugin-cloud'] },
  /**
   * Two-factor authentication (`future.unstableAdminMfa`): the profile, login, Security and Users
   * screens of the feature exist only with the flag on.
   */
  'admin-mfa': { config: { features: { future: { unstableAdminMfa: true } } } },
} satisfies Record<string, AppVariantDefinition>;

export type AppVariant = keyof typeof APP_VARIANTS;

/** Stored in the variant's template. Like the other markers, its name must not match `*.env*`. */
const MARKER_FILE = '.tests-variant.json';

/** The template app of a variant, which its workers copy: `ui-legacy-media-library`. */
export const variantAppName = (base: string, variant: AppVariant) => `${base}-${variant}`;

const definitionHash = (variant: AppVariant) =>
  createHash('sha256').update(JSON.stringify(APP_VARIANTS[variant])).digest('hex');

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** Resolves once `file` is gone, from the file system's change events (no polling). */
const waitForRemoval = (file: string) =>
  new Promise<void>((resolve, reject) => {
    const watcher = fs.watch(path.dirname(file), () => {
      if (!fs.existsSync(file)) {
        watcher.close();
        resolve();
      }
    });
    watcher.on('error', reject);
    // Removed between the failed open and the watch.
    if (!fs.existsSync(file)) {
      watcher.close();
      resolve();
    }
  });

/**
 * Run `fn` while holding `file`, a lock between the workers of the run: two workers can start on
 * the same variant at once, and only one may build it. A lock left by a process that died (a run
 * stopped in the middle of a build) is taken over.
 */
const withLock = async <T>(file: string, fn: () => Promise<T>): Promise<T> => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (;;) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
      const owner = Number(fs.readFileSync(file, 'utf8'));
      if (owner && !isAlive(owner)) {
        fs.rmSync(file, { force: true });
      } else {
        await waitForRemoval(file);
      }
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(file, { force: true });
  }
};

/**
 * The template app of a variant, ready for its workers to copy: a copy of the ui app
 * (`cloneApp`), with the variant's config and dependencies, and its own admin build. Prepared by
 * the first worker that needs it, never in global setup, so a run without a variant spec doesn't
 * pay the build. It is kept between runs, and rebuilt when the ui app changes (`cloneApp` copies
 * it again, without this marker) or the variant's definition does.
 */
export const prepareAppVariant = async (template: App, variant: AppVariant): Promise<App> => {
  const name = variantAppName(template.name, variant);
  return withLock(path.join(APPS_DIR, `${name}.lock`), async () => {
    let app = cloneApp(template, name);
    const marker = path.join(app.dir, MARKER_FILE);
    const hash = definitionHash(variant);
    const current = fs.existsSync(marker)
      ? JSON.parse(fs.readFileSync(marker, 'utf8')).definition
      : undefined;
    if (current === hash) {
      return app;
    }
    if (current !== undefined) {
      // The definition changed: start from the ui app again, so nothing it dropped stays.
      fs.rmSync(app.dir, { recursive: true, force: true });
      app = cloneApp(template, name);
    }

    const definition: AppVariantDefinition = APP_VARIANTS[variant];
    for (const [file, values] of Object.entries(definition.config ?? {})) {
      scaffoldConfig(app, file, values);
    }
    for (const dependency of definition.dependencies ?? []) {
      scaffoldDependency(app, dependency);
    }
    await buildAdmin(app);
    // Written last, so a build stopped halfway is done again next time.
    fs.writeFileSync(marker, `${JSON.stringify({ definition: hash }, null, 2)}\n`);
    return app;
  });
};
