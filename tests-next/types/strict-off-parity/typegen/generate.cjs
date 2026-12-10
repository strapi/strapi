'use strict';

// Runs the type generators of one checkout on the fixed schemas, as `strapi ts:generate-types` does
// with the given artifacts, without booting Strapi. Run by ../typegen.cjs in a child process: each
// checkout's generators load their own copy of their modules.
//
// Usage: node generate.cjs <generators package folder> <schemas.json> <application folder>
//          <artifacts JSON>

const fs = require('node:fs');

const [generatorsDirectory, schemasFile, appDirectory, artifacts] = process.argv.slice(2);

const { generators } = require(generatorsDirectory);
const { contentTypes, components } = JSON.parse(fs.readFileSync(schemasFile, 'utf8'));

generators
  .generate({
    strapi: {
      contentTypes,
      components,
      // Only the strict artifacts read the configuration: every key takes its default.
      config: { get: (_name, fallback) => fallback },
    },
    pwd: appDirectory,
    artifacts: JSON.parse(artifacts),
    logger: { silent: true },
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
