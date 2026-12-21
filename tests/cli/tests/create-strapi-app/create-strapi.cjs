/**
 * Runs `createStrapi` of the workspace create-strapi-app with a scope, and exits with its exit
 * code. The CLI entry cannot be used for a project with an admin: it installs the dependencies
 * from the registry, and the test apps resolve `@strapi/*` from the repo root instead.
 *
 *   node create-strapi.cjs <create-strapi-app package folder> '<scope as JSON>'
 */

const path = require('node:path');

const { createStrapi } = require(path.join(process.argv[2], 'dist', 'index.js'));

createStrapi(JSON.parse(process.argv[3])).then(
  () => process.exit(process.exitCode ?? 0),
  (error) => {
    console.error(error);
    process.exit(1);
  }
);
