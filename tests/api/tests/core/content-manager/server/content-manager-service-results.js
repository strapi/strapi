'use strict';

/**
 * The Content Manager services the old test called in its own process:
 * `document-manager.findLocales` and `document-metadata.getManyAvailableStatus`. Each action
 * returns the rows with their shape, read here because JSON would turn a `Date` into a string:
 * `shape` for the row, `nested` for each object it holds (a populated relation).
 */

/** The runtime type of each value, keyed by field: `null`, `array`, `date` or the `typeof`. */
const shapeOf = (row) =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => {
      if (value === null) return [key, 'null'];
      if (Array.isArray(value)) return [key, 'array'];
      if (value instanceof Date) return [key, 'date'];
      return [key, typeof value];
    })
  );

const withShape = (row) => {
  const shape = shapeOf(row);

  return {
    row,
    shape,
    nested: Object.fromEntries(
      Object.keys(row)
        .filter((key) => shape[key] === 'object')
        .map((key) => [key, shapeOf(row[key])])
    ),
  };
};

const getDocumentManager = (strapi) => strapi.plugin('content-manager').service('document-manager');

module.exports = {
  actions: {
    async findLocales({ strapi }, { id, uid, opts }) {
      const rows = await getDocumentManager(strapi).findLocales(id, uid, opts);
      return rows.map(withShape);
    },

    /**
     * `getManyAvailableStatus(uid, documents)`. With `findLocales` (`{ id, opts }`), the documents
     * are the rows that call returns, passed as they are.
     */
    async getManyAvailableStatus({ strapi }, { uid, documents, findLocales }) {
      const batch = findLocales
        ? await getDocumentManager(strapi).findLocales(findLocales.id, uid, findLocales.opts)
        : documents;
      const rows = await strapi
        .plugin('content-manager')
        .service('document-metadata')
        .getManyAvailableStatus(uid, batch);
      return rows.map(withShape);
    },
  },
};
