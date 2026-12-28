'use strict';

/**
 * Calls the upload plugin services in the server and returns what they resolve to. Results go
 * through JSON: `{ value }` keeps an `undefined` result apart from `null` (the key is dropped).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// The upload pipeline consumes the file it gets, so each call gets a fresh copy of the fixture.
const withInputFiles = async (fixtures, fn) => {
  const tmpDir = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'strapi-upload-service-results-')
  );

  try {
    const files = await Promise.all(
      fixtures.map(async ({ file, mimetype }) => {
        const originalFilename = path.basename(file);
        const filepath = path.join(tmpDir, `${Math.random()}-${originalFilename}`);
        await fs.promises.copyFile(file, filepath);
        const { size } = await fs.promises.stat(filepath);
        return { filepath, originalFilename, mimetype, size };
      })
    );

    const result = await fn(files);
    return result;
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
};

module.exports = {
  actions: {
    async call({ strapi }, { service, method, args = [] }) {
      const uploadService = strapi.plugin('upload').service(service);
      return { value: await uploadService[method](...args) };
    },

    async upload({ strapi }, { fixtures, fileInfo }) {
      return withInputFiles(fixtures, (files) =>
        strapi.plugin('upload').service('upload').upload({ data: { fileInfo }, files })
      );
    },

    async replace({ strapi }, { id, fixture, fileInfo }) {
      return withInputFiles([fixture], ([file]) =>
        strapi.plugin('upload').service('upload').replace(id, { data: { fileInfo }, file })
      );
    },
  },
};
