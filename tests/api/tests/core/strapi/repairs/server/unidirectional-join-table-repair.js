'use strict';

const PRODUCT_UID = 'api::repair-product.repair-product';
const BOX_UID = 'api::repair-box.repair-box';

// Local cleaner used for tests to have full control and avoid coupling to core internals
const createTestCleaner = (strapi) => async (db, joinTableName, relation) => {
  try {
    const targetModel = db.metadata.get(relation.target);
    if (!targetModel) {
      return 0;
    }

    // Check if target supports D&P
    const targetCt = strapi.contentTypes?.[relation.target];
    const targetSupportsDP = !!targetCt?.options?.draftAndPublish;
    if (!targetSupportsDP) {
      return 0;
    }

    // Column names
    const sourceColumn = relation.joinTable.joinColumn.name;
    const targetColumn = relation.joinTable.inverseJoinColumn.name;

    // Load join rows with target published_at
    const rows = await db
      .connection(joinTableName)
      .select(
        `${joinTableName}.id as join_id`,
        `${joinTableName}.${sourceColumn} as source_id`,
        `${joinTableName}.${targetColumn} as target_id`,
        `${targetModel.tableName}.published_at as target_published_at`,
        `${targetModel.tableName}.document_id as target_document_id`
      )
      .leftJoin(
        targetModel.tableName,
        `${joinTableName}.${targetColumn}`,
        `${targetModel.tableName}.id`
      );

    // Group by component instance (source)
    const bySource = {};
    for (const r of rows) {
      const key = String(r.source_id);
      bySource[key] = bySource[key] || [];
      bySource[key].push(r);
    }

    // Resolve table names for our parents to detect D&P support
    const productMd = db.metadata.get(PRODUCT_UID);
    const boxMd = db.metadata.get(BOX_UID);
    const productCmpsTable = productMd?.tableName ? `${productMd.tableName}_cmps` : undefined;
    const boxCmpsTable = boxMd?.tableName ? `${boxMd.tableName}_cmps` : undefined;

    const toDelete = [];

    for (const [sourceId, entries] of Object.entries(bySource)) {
      if (entries.length <= 1) continue;

      // Parent D&P check: find component row to get entity_id
      let parentSupportsDP = true;
      try {
        // Prefer mapping tables to detect parent type reliably
        let productParent = null;
        let boxParent = null;
        if (productCmpsTable) {
          productParent = await db
            .connection(productCmpsTable)
            .select('entity_id')
            .where('cmp_id', Number(sourceId))
            .first();
        }
        if (!productParent && boxCmpsTable) {
          boxParent = await db
            .connection(boxCmpsTable)
            .select('entity_id')
            .where('cmp_id', Number(sourceId))
            .first();
        }
        if (boxParent) parentSupportsDP = false;
      } catch {
        // If any error, default to safe side: do not delete
        parentSupportsDP = false;
      }
      if (!parentSupportsDP) {
        continue;
      }

      // For each document, if both draft and published relations exist, delete the published one(s)
      const byDoc = {};
      for (const e of entries) {
        const key = String(e.target_document_id ?? '');
        byDoc[key] = byDoc[key] || [];
        byDoc[key].push(e);
      }
      for (const [docId, docEntries] of Object.entries(byDoc)) {
        if (!docId || docEntries.length <= 1) continue;
        const publishedEntries = docEntries.filter((e) => e.target_published_at !== null);
        const draftEntries = docEntries.filter((e) => e.target_published_at === null);
        if (publishedEntries.length > 0 && draftEntries.length > 0) {
          for (const pub of publishedEntries) toDelete.push(pub.join_id);
        }
      }
    }

    if (toDelete.length > 0) {
      await db.connection(joinTableName).whereIn('id', toDelete).del();
    }

    return toDelete.length;
  } catch {
    return 0;
  }
};

module.exports = {
  actions: {
    relationInfo({ strapi }, { uid, attribute, label }) {
      const metadata = strapi.db.metadata.get(uid);
      if (!metadata) {
        throw new Error(`${label} metadata not found`);
      }
      const relation = metadata.attributes?.[attribute];
      if (!relation?.joinTable) {
        throw new Error(`${label} ${attribute} relation not found`);
      }
      const joinTableName = relation.joinTable.name;
      const sourceColumn = relation.joinTable.joinColumn.name;
      const targetColumn = relation.joinTable.inverseJoinColumn.name;
      return { joinTableName, sourceColumn, targetColumn };
    },

    selectAll({ strapi }, { table }) {
      return strapi.db.connection(table).select('*');
    },

    selectWhere({ strapi }, { table, column, value }) {
      return strapi.db.connection(table).select('*').where(column, value);
    },

    async selectFirst({ strapi }, { table, column, value }) {
      return { row: await strapi.db.connection(table).select('*').where(column, value).first() };
    },

    async insert({ strapi }, { table, row }) {
      await strapi.db.connection(table).insert(row);
    },

    processUnidirectionalJoinTables({ strapi }) {
      return strapi.db.repair.processUnidirectionalJoinTables(createTestCleaner(strapi));
    },
  },
};
