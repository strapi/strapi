'use strict';

/** The future flags are read on each request: the flag is turned on and off without a restart. */
module.exports = {
  actions: {
    setConfig({ strapi }, { path, value }) {
      strapi.config.set(path, value);
    },
    setFolderPath({ strapi }, { id, folderPath }) {
      return strapi.db.query('plugin::upload.file').update({ where: { id }, data: { folderPath } });
    },
  },
};
