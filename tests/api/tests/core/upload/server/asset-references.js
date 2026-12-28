'use strict';

/**
 * The upload `assetReferences` resolver, which no route exposes as is: the endpoint only returns
 * the page built from it.
 */
module.exports = {
  actions: {
    findReferencingVersions({ strapi }, { fileIds }) {
      return strapi.plugin('upload').service('assetReferences').findReferencingVersions(fileIds);
    },

    /** The rows of the join table of the file `related` relation that point to the file */
    async countFileReferences({ strapi }, { fileId }) {
      const { joinTable } = strapi.db.metadata.get('plugin::upload.file').attributes.related;
      const rows = await strapi.db
        .getConnection(joinTable.name)
        .where(joinTable.joinColumn.name, fileId);

      return rows.length;
    },
  },
};
