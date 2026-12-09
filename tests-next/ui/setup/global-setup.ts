import fs from 'node:fs';
import path from 'node:path';

import { appPaths, prepareApp, scaffoldServerScript } from '@strapi/tests-shared';

import { UI_APP_NAME } from '../fixtures/app';
import {
  extraPlugins,
  extraPluginsFingerprint,
  hasOtherExtraPlugins,
  scaffoldExtraPlugins,
} from './extra-plugins';
import { scaffoldUiSchema } from './schema';

/**
 * Once per run: generate the app and build its admin panel with this run's env, or reuse the ones
 * of the previous run when nothing that shapes them changed (see prepareApp). Then write its
 * content types (setup/schema.ts) and its preview config (setup/server/preview.js), which the admin
 * build doesn't depend on. Each worker then runs its own copy of it with `--no-build-admin` (see
 * fixtures/app.ts). TESTS_REGENERATE=true starts from a new app.
 *
 * With STRAPI_ENTERPRISE_PLUGINS_PATH, the app also enables the plugins installed there (see
 * setup/extra-plugins.ts), before the admin build so the bundle has their admin code. Another
 * plugin set or version rebuilds the admin; a run without one of them starts from a new app.
 */
export default async function globalSetup() {
  const start = Date.now();
  const plugins = extraPlugins();
  const template = appPaths(UI_APP_NAME);
  if (hasOtherExtraPlugins(template, plugins)) {
    fs.rmSync(template.dir, { recursive: true, force: true });
  }
  const { app, generated, built } = await prepareApp({
    name: UI_APP_NAME,
    beforeBuild: (prepared) => scaffoldExtraPlugins(prepared, plugins),
    adminInputs: extraPluginsFingerprint(plugins),
  });
  scaffoldUiSchema(app);
  scaffoldServerScript(app, path.join(__dirname, 'server', 'preview.js'));
  const steps = [
    generated ? 'generated' : 'reused',
    built ? 'admin built' : 'admin reused',
    ...(plugins.length > 0 ? [`with ${plugins.map(({ name }) => name).join(', ')}`] : []),
  ];
  console.log(`ui app ${steps.join(', ')} in ${((Date.now() - start) / 1000).toFixed(1)} s`);
}
