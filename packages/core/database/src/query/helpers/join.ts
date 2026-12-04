import { sql, type SQL } from 'drizzle-orm';

import type { Database } from '../..';
import { columnRef, toOperand, type OrderTerm } from '../sql-builder';
import type { Ctx } from '../types';

export interface Join {
  method?: 'leftJoin' | 'innerJoin';
  alias: string;
  referencedTable: string;
  referencedColumn: string;
  rootColumn: string;
  rootTable?: string;
  on?: Record<string, any>;
  orderBy?: Record<string, 'asc' | 'desc'>;
  /** Model whose scopes apply. On a join table, the target, so a hidden target drops the link */
  uid?: string;
  /** Column that holds the `uid` ids. Defaults to id */
  idColumn?: string;
  scope?: SQL;
}

interface JoinOptions {
  alias: string;
  refAlias?: string;
  attributeName: string;
  attribute: any;
}

interface PivotJoinOptions {
  alias: string;
  refAlias?: string;
  joinTable: any;
  targetMeta: any;
}

const createPivotJoin = (
  ctx: Ctx,
  { alias, refAlias, joinTable, targetMeta }: PivotJoinOptions
) => {
  const { qb } = ctx;
  const joinAlias = qb.getAlias();
  qb.join({
    alias: joinAlias,
    referencedTable: joinTable.name,
    referencedColumn: joinTable.joinColumn.name,
    rootColumn: joinTable.joinColumn.referencedColumn,
    rootTable: alias,
    on: joinTable.on,
    uid: targetMeta.uid,
    idColumn: joinTable.inverseJoinColumn.name,
  });

  const subAlias = refAlias || qb.getAlias();
  qb.join({
    alias: subAlias,
    referencedTable: targetMeta.tableName,
    referencedColumn: joinTable.inverseJoinColumn.referencedColumn,
    rootColumn: joinTable.inverseJoinColumn.name,
    rootTable: joinAlias,
  });

  return subAlias;
};

const createJoin = (ctx: Ctx, { alias, refAlias, attributeName, attribute }: JoinOptions) => {
  const { db, qb, uid } = ctx;

  if (attribute.type !== 'relation') {
    throw new Error(`Cannot join on non relational field ${attributeName}`);
  }

  const targetMeta = db.metadata.get(attribute.target);

  if (['morphOne', 'morphMany'].includes(attribute.relation)) {
    const targetAttribute = targetMeta.attributes[attribute.morphBy];

    // @ts-expect-error - morphBy is not defined on the attribute
    const { joinTable, morphColumn } = targetAttribute;

    if (morphColumn) {
      const subAlias = refAlias || qb.getAlias();

      qb.join({
        alias: subAlias,
        referencedTable: targetMeta.tableName,
        referencedColumn: morphColumn.idColumn.name,
        rootColumn: morphColumn.idColumn.referencedColumn,
        rootTable: alias,
        on: {
          [morphColumn.typeColumn.name]: uid,
          ...morphColumn.on,
        },
        uid: targetMeta.uid,
      });

      return subAlias;
    }

    if (joinTable) {
      const joinAlias = qb.getAlias();

      qb.join({
        alias: joinAlias,
        referencedTable: joinTable.name,
        referencedColumn: joinTable.morphColumn.idColumn.name,
        rootColumn: joinTable.morphColumn.idColumn.referencedColumn,
        rootTable: alias,
        on: {
          [joinTable.morphColumn.typeColumn.name]: uid,
          field: attributeName,
        },
        uid: targetMeta.uid,
        idColumn: joinTable.joinColumn.name,
      });

      const subAlias = refAlias || qb.getAlias();

      qb.join({
        alias: subAlias,
        referencedTable: targetMeta.tableName,
        referencedColumn: joinTable.joinColumn.referencedColumn,
        rootColumn: joinTable.joinColumn.name,
        rootTable: joinAlias,
      });

      return subAlias;
    }

    return alias;
  }

  const { joinColumn } = attribute;

  if (joinColumn) {
    const subAlias = refAlias || qb.getAlias();
    qb.join({
      alias: subAlias,
      referencedTable: targetMeta.tableName,
      referencedColumn: joinColumn.referencedColumn,
      rootColumn: joinColumn.name,
      rootTable: alias,
      uid: targetMeta.uid,
    });
    return subAlias;
  }

  const { joinTable } = attribute;
  if (joinTable) {
    return createPivotJoin(ctx, { alias, refAlias, joinTable, targetMeta });
  }

  return alias;
};

// TODO: toColumnName for orderBy & on
const buildJoin = (db: Database, join: Join): { join: SQL; orderBy: OrderTerm[] } => {
  const {
    method = 'leftJoin',
    alias,
    referencedTable,
    referencedColumn,
    rootColumn,
    // FIXME: qb.alias can't exist here
    rootTable, // = qb.alias
    on,
    orderBy,
    scope,
  } = join;

  const conditions: SQL[] = [
    sql`${columnRef(`${rootTable}.${rootColumn}`)} = ${columnRef(`${alias}.${referencedColumn}`)}`,
  ];

  if (on) {
    for (const key of Object.keys(on)) {
      const value = on[key];
      conditions.push(
        value === null
          ? sql`${columnRef(`${alias}.${key}`)} is null`
          : sql`${columnRef(`${alias}.${key}`)} = ${toOperand(value)}`
      );
    }
  }

  if (scope) {
    conditions.push(scope);
  }

  const keyword = sql.raw(method === 'innerJoin' ? 'inner join' : 'left join');

  return {
    join: sql`${keyword} ${db.table(referencedTable)} as ${sql.identifier(alias)} on ${sql.join(
      conditions,
      sql` and `
    )}`,
    orderBy: Object.keys(orderBy ?? {}).map((column) => ({
      expression: columnRef(`${alias}.${column}`),
      order: orderBy![column],
    })),
  };
};

const buildJoins = (db: Database, joins: Join[]) => {
  const built = joins.map((join) => buildJoin(db, join));
  return {
    joins: built.map((item) => item.join),
    orderBy: built.flatMap((item) => item.orderBy),
  };
};

export { createJoin, createPivotJoin, buildJoins, buildJoin };
