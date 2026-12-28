'use strict';

/**
 * Media Library fixtures for the MCP upload tests, through the real upload and folder services:
 * a media asset is a provider-backed file plus a row, so the rows get a real `hash`, `url`,
 * `provider` and `folderPath`, as when the admin API creates them.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MIME_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.pdf': 'application/pdf',
};

module.exports = {
  actions: {
    /** The folder service computes `path` and `pathId`. */
    async seedFolder({ strapi }, { name, parentId = null }) {
      return strapi.plugin('upload').service('folder').create({ name, parent: parentId });
    },

    /**
     * Uploads a copy of `file` (the upload pipeline consumes the file it is handed). `createdBy`
     * records the asset's creator, which the `admin::is-creator` condition matches on.
     */
    async seedAsset({ strapi }, { file, name, folderId, alternativeText, caption, createdBy }) {
      const fixture = path.basename(file);
      const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'strapi-mcp-media-'));
      const filepath = path.join(tmpDir, fixture);
      await fs.promises.copyFile(file, filepath);

      const fileInfo = {};
      if (alternativeText !== undefined) fileInfo.alternativeText = alternativeText;
      if (caption !== undefined) fileInfo.caption = caption;
      if (name !== undefined) fileInfo.name = name;
      if (folderId !== undefined && folderId !== null) fileInfo.folder = folderId;

      try {
        const [uploaded] = await strapi
          .plugin('upload')
          .service('upload')
          .upload(
            {
              data: { fileInfo },
              files: [
                {
                  filepath,
                  originalFilename: name ?? fixture,
                  mimetype: MIME_TYPES[path.extname(fixture).toLowerCase()],
                  size: (await fs.promises.stat(filepath)).size,
                },
              ],
            },
            // The service passes `user` on to setCreatorFields.
            createdBy ? { user: createdBy } : undefined
          );
        return uploaded;
      } finally {
        await fs.promises.rm(tmpDir, { recursive: true, force: true });
      }
    },

    /**
     * Gives a folder the id of an asset. `id` is not writable through the folder service, so this
     * goes straight to the row: the collision is the fixture, not the behaviour.
     */
    async renumberFolder({ strapi }, { from, to }) {
      await strapi.db
        .connection(strapi.getModel('plugin::upload.folder').collectionName)
        .where({ id: from })
        .update({ id: to });
    },

    /** Deletes rows directly: a provider delete failing on a missing file must not fail cleanup. */
    async cleanup({ strapi }) {
      await strapi.db.query('plugin::upload.file').deleteMany({});
      await strapi.db.query('plugin::upload.folder').deleteMany({});
    },
  },
};
