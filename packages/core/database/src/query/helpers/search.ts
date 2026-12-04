import _ from 'lodash';
import { sql, type SQL } from 'drizzle-orm';

import * as types from '../../utils/types';
import { toColumnName } from './transform';
import type { Ctx } from '../types';
import { columnRef, or } from '../sql-builder';

export const buildSearch = (query: string, ctx: Ctx): SQL | undefined => {
  const { qb, uid, db } = ctx;
  const meta = db.metadata.get(uid);

  const { attributes } = meta;

  const searchColumns = ['id'];

  const stringColumns = Object.keys(attributes).filter((attributeName) => {
    const attribute = attributes[attributeName];
    return (
      types.isScalarAttribute(attribute) &&
      types.isString(attribute.type) &&
      attribute.searchable !== false
    );
  });

  searchColumns.push(...stringColumns);

  if (!Number.isNaN(_.toNumber(query))) {
    const numberColumns = Object.keys(attributes).filter((attributeName) => {
      const attribute = attributes[attributeName];
      return (
        types.isScalarAttribute(attribute) &&
        types.isNumber(attribute.type) &&
        attribute.searchable !== false
      );
    });

    searchColumns.push(...numberColumns);
  }

  const pattern = `%${escapeQuery(query, '*%\\')}%`;

  const conditions = searchColumns.map((attr) => {
    const column = columnRef(qb.aliasColumn(toColumnName(meta, attr)) as string);

    switch (db.dialect.client) {
      case 'postgres':
        return sql`${column}::text ILIKE ${pattern}`;
      case 'sqlite':
        return sql`${column} LIKE ${pattern} ESCAPE '\\'`;
      default:
        return sql`${column} LIKE ${pattern}`;
    }
  });

  return or(conditions);
};

export const escapeQuery = (query: string, charsToEscape: string, escapeChar = '\\') => {
  return query
    .split('')
    .reduce(
      (escapedQuery, char) =>
        charsToEscape.includes(char)
          ? `${escapedQuery}${escapeChar}${char}`
          : `${escapedQuery}${char}`,
      ''
    );
};
