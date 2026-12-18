'use strict';

/**
 * What the database layer made of the two `email-template` types: the model's collection name
 * and the table its metadata points at. No route exposes either.
 */
module.exports = {
  actions: {
    tables({ strapi }, { uids }) {
      return Object.fromEntries(
        uids.map((uid) => [
          uid,
          {
            collectionName: strapi.getModel(uid).collectionName,
            tableName: strapi.db.metadata.get(uid).tableName,
          },
        ])
      );
    },
  },
};
