'use strict';

/**
 * The data transfer providers run in the server, against its own instance, as the old test ran
 * them against the Strapi of its process: the local source exports the configuration (reading the
 * logo bytes from disk), the local destination restores it. Each action returns what it saw.
 */

const path = require('node:path');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const { strapi: dataTransfer } = require('@strapi/data-transfer');

const { createLocalStrapiSourceProvider, createLocalStrapiDestinationProvider } =
  dataTransfer.providers;

const restoreConfiguration = async (strapi, item) => {
  const destination = createLocalStrapiDestinationProvider({
    getStrapi: async () => strapi,
    autoDestroy: false,
    strategy: 'restore',
    restore: { configuration: { coreStore: false, webhook: false } },
  });

  await destination.bootstrap();

  try {
    const writeStream = await destination.createConfigurationWriteStream();
    await pipeline(Readable.from([item]), writeStream);
  } finally {
    await destination.close();
  }
};

module.exports = {
  actions: {
    uploadsDir({ strapi }) {
      return path.join(strapi.dirs.static.public, 'uploads');
    },

    async setProjectSettings({ strapi }, { value }) {
      await strapi.store({ type: 'core', name: 'admin' }).set({ key: 'project-settings', value });
    },

    async exportConfiguration({ strapi }) {
      const source = createLocalStrapiSourceProvider({
        getStrapi: async () => strapi,
        autoDestroy: false,
      });

      await source.bootstrap();

      try {
        const items = [];
        for await (const item of source.createConfigurationReadStream()) {
          items.push(item);
        }
        return items;
      } finally {
        await source.close();
      }
    },

    async restoreConfiguration({ strapi }, { item }) {
      await restoreConfiguration(strapi, item);
    },

    /**
     * Restores with a stub remote provider (S3, Cloudinary…) in place of the local one, so the
     * real restore wiring runs against a non-local provider. Returns what the stub received.
     */
    async restoreConfigurationToRemoteProvider({ strapi }, { item }) {
      const uploadPlugin = strapi.plugin('upload');
      const originalProvider = uploadPlugin.provider;
      const originalProviderName = strapi.config.get('plugin::upload.provider');

      const remoteUploads = [];
      uploadPlugin.provider = {
        ...originalProvider,
        async uploadStream(file) {
          remoteUploads.push({ provider: file.provider, mime: file.mime, hash: file.hash });
          file.url = `https://cdn.example.com/${file.hash}${file.ext}`;
        },
      };
      strapi.config.set('plugin::upload.provider', 'aws-s3');

      try {
        await restoreConfiguration(strapi, item);
      } finally {
        uploadPlugin.provider = originalProvider;
        strapi.config.set('plugin::upload.provider', originalProviderName);
      }

      return remoteUploads;
    },
  },
};
