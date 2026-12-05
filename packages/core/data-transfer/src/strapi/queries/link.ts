import { clone } from 'lodash';
import { drizzleOrm } from '@strapi/database';
import type { Core, UID } from '@strapi/types';

import { ILink } from '../../types';

const { aliasedTable, and, eq, exists, isNotNull, sql } = drizzleOrm;

// TODO: Remove any types when we'll have types for DB metadata

const TARGET_EXISTS_ALIAS = '__target_exists';
const LEFT_EXISTS_ALIAS = '__left_exists';
const RIGHT_EXISTS_ALIAS = '__right_exists';
const EXISTENCE_CHECK_CHUNK_SIZE = 1000;

const getMetadataTableName = (strapi: Core.Strapi, uid: string) => {
  const metadata = strapi.db.metadata.get(uid);

  if (!metadata) {
    throw new Error(`No metadata found for ${uid}`);
  }

  return metadata.tableName;
};

const refKey = (ref: number | string) => `${typeof ref}:${ref}`;

/**
 * Batch-load which refs exist for a content type. Handles numeric `id` refs and
 * string `documentId` refs separately, chunked to keep `IN (...)` lists bounded.
 */
const loadExistingRefs = async (
  strapi: Core.Strapi,
  uid: string,
  refs: Array<number | string>
): Promise<Set<string>> => {
  const existing = new Set<string>();

  // Stale morph type UIDs (removed components/CTs) have no metadata — treat as orphaned.
  if (!strapi.db.metadata.has(uid)) {
    return existing;
  }

  const uniqueRefs = [...new Set(refs)];
  const numericIds = uniqueRefs.filter((ref): ref is number => typeof ref === 'number');
  const documentIds = uniqueRefs.filter((ref): ref is string => typeof ref === 'string');

  for (let i = 0; i < numericIds.length; i += EXISTENCE_CHECK_CHUNK_SIZE) {
    const chunk = numericIds.slice(i, i + EXISTENCE_CHECK_CHUNK_SIZE);
    const rows = await strapi.db.query(uid as UID.Schema).findMany({
      select: ['id'],
      where: { id: { $in: chunk } },
    });

    for (const row of rows) {
      existing.add(refKey(row.id as number));
    }
  }

  for (let i = 0; i < documentIds.length; i += EXISTENCE_CHECK_CHUNK_SIZE) {
    const chunk = documentIds.slice(i, i + EXISTENCE_CHECK_CHUNK_SIZE);
    const rows = await strapi.db.query(uid as UID.Schema).findMany({
      select: ['id', 'documentId'],
      where: { documentId: { $in: chunk } },
    });

    for (const row of rows) {
      if (row.documentId != null) {
        existing.add(refKey(row.documentId as string));
      }
    }
  }

  return existing;
};

/**
 * Filter morph links in batches. The morph owner (`left`) is not checked:
 * morphColumn rows come from the owner table itself, and morph join-table
 * owners are FK-backed. Only dynamic morph targets (`right`) need existence
 * checks, and those have no DB-level FK.
 */
const filterMorphLinksByTargetExistence = async function* filterMorphLinksByTargetExistence(
  strapi: Core.Strapi,
  links: ILink[],
  onOrphanedLink?: (link: ILink) => void
): AsyncGenerator<ILink> {
  const refsByType = new Map<string, Array<number | string>>();

  for (const link of links) {
    const { type, ref } = link.right;

    if (ref == null || type == null) {
      onOrphanedLink?.(link);
    } else {
      const bucket = refsByType.get(type) ?? [];
      bucket.push(ref);
      refsByType.set(type, bucket);
    }
  }

  const existingByType = new Map<string, Set<string>>();

  for (const [type, refs] of refsByType) {
    existingByType.set(type, await loadExistingRefs(strapi, type, refs));
  }

  for (const link of links) {
    const { type, ref } = link.right;

    if (ref == null || type == null) {
      // already reported above
    } else if (existingByType.get(type)?.has(refKey(ref))) {
      yield link;
    } else {
      onOrphanedLink?.(link);
    }
  }
};

export interface LinkQueryOptions {
  onOrphanedLink?: (link: ILink) => void;
}

export const createLinkQuery = (strapi: Core.Strapi, trx?: unknown, options?: LinkQueryOptions) => {
  const { onOrphanedLink } = options ?? {};

  const query = () => {
    // Runs in `trx` when given, else in the current transaction (or outside of any)
    const database = () => strapi.db.drizzle(trx);

    // The Drizzle table of a table Strapi manages (it carries the schema name, if any). Its
    // columns are keyed by their DB column name.
    const table = (tableName: string) => strapi.db.table(tableName) as any;

    async function* generateAllForAttribute(uid: string, fieldName: string): AsyncGenerator<ILink> {
      const metadata = strapi.db.metadata.get(uid);

      if (!metadata) {
        throw new Error(`No metadata found for ${uid}`);
      }

      const attributes = filterValidRelationalAttributes(metadata.attributes);

      if (!(fieldName in attributes)) {
        throw new Error(`${fieldName} is not a valid relational attribute name`);
      }

      const attribute = attributes[fieldName];

      const kind = getLinkKind(attribute, uid);
      const { relation, target } = attribute;

      // The relation is stored in the same table
      // TODO: handle manyToOne joinColumn
      if (attribute.joinColumn) {
        const joinColumnName: string = attribute.joinColumn.name;
        const referencedColumn = attribute.joinColumn.referencedColumn ?? 'id';
        const owner = aliasedTable(table(metadata.tableName), 'owner') as any;
        const targetTable = aliasedTable(
          table(getMetadataTableName(strapi, target)),
          'target'
        ) as any;

        // Use EXISTS (not JOIN): joining on non-unique referencedColumn (e.g. i18n
        // document_id) multiplies owner rows by matching target locales.
        const targetExistsSubquery = () =>
          database()
            .select({ one: sql`1` })
            .from(targetTable)
            .where(eq(targetTable[referencedColumn], owner[joinColumnName]));

        const qb = database()
          .select({
            id: owner.id,
            [joinColumnName]: owner[joinColumnName],
            ...(onOrphanedLink
              ? // Wrapped in parentheses: Drizzle already wraps the subquery, and some
                // dialects reject a bare `exists` expression in a SELECT list.
                { [TARGET_EXISTS_ALIAS]: sql`(${exists(targetExistsSubquery())})` }
              : {}),
          })
          .from(owner)
          .where(
            onOrphanedLink
              ? isNotNull(owner[joinColumnName])
              : and(isNotNull(owner[joinColumnName]), exists(targetExistsSubquery()))
          );

        // TODO: stream the query to improve performances
        const entries: Record<string, any>[] = await qb;

        for (const entry of entries) {
          const ref = entry[joinColumnName];
          const link: ILink = {
            kind,
            relation,
            left: { type: uid, ref: entry.id, field: fieldName },
            right: { type: target, ref },
          };

          // EXISTS yields 0/1 (or boolean); treat falsy as orphaned.
          if (onOrphanedLink && !entry[TARGET_EXISTS_ALIAS]) {
            onOrphanedLink(link);
          } else {
            yield link;
          }
        }
      }

      // The relation uses a join table
      if (attribute.joinTable) {
        const {
          name,
          joinColumn,
          inverseJoinColumn,
          orderColumnName,
          morphColumn,
          inverseOrderColumnName,
        } = attribute.joinTable;

        type Columns = {
          left: { ref: string | null; order?: string };
          right: { ref: string | null; order?: string; type?: string; field?: string };
        };

        const columns: Columns = {
          left: { ref: null },
          right: { ref: null },
        };

        const left: Partial<ILink['left']> = { type: uid, field: fieldName };
        const right: Partial<ILink['right']> = {};

        if (kind === 'relation.basic' || kind === 'relation.circular') {
          right.type = attribute.target;
          right.field = attribute.inversedBy;

          columns.left.ref = joinColumn.name;
          columns.right.ref = inverseJoinColumn.name;

          if (orderColumnName) {
            columns.left.order = orderColumnName as string;
          }

          if (inverseOrderColumnName) {
            columns.right.order = inverseOrderColumnName as string;
          }

          const joinTable = aliasedTable(table(name), 'join') as any;
          const leftTable = aliasedTable(table(metadata.tableName), 'left') as any;
          const rightTable = aliasedTable(
            table(getMetadataTableName(strapi, attribute.target)),
            'right'
          ) as any;
          const leftReferencedColumn = leftTable[joinColumn.referencedColumn ?? 'id'];
          const rightReferencedColumn = rightTable[inverseJoinColumn.referencedColumn ?? 'id'];

          const validColumns = [
            columns.left.ref,
            columns.left.order,
            columns.right.ref,
            columns.right.order,
          ].filter((column: string | null | undefined) => column != null) as string[];

          const buildJoinTableLink = (entry: Record<string, unknown>): ILink => {
            const linkLeft: Partial<ILink['left']> = { type: uid, field: fieldName };
            const linkRight: Partial<ILink['right']> = {
              type: attribute.target,
              field: attribute.inversedBy,
            };

            if (columns.left.ref) {
              linkLeft.ref = entry[columns.left.ref] as number;
            }

            if (columns.right.ref) {
              linkRight.ref = entry[columns.right.ref] as number;
            }

            if (columns.left.order) {
              linkLeft.pos = entry[columns.left.order] as number;
            }

            if (columns.right.order) {
              linkRight.pos = entry[columns.right.order] as number;
            }

            return {
              kind,
              relation,
              left: clone(linkLeft as ILink['left']),
              right: clone(linkRight as ILink['right']),
            };
          };

          const selectColumns = {
            ...Object.fromEntries(validColumns.map((column) => [column, joinTable[column]])),
            ...(onOrphanedLink
              ? {
                  [LEFT_EXISTS_ALIAS]: leftReferencedColumn,
                  [RIGHT_EXISTS_ALIAS]: rightReferencedColumn,
                }
              : {}),
          };

          const joinQb = database().select(selectColumns).from(joinTable);
          const leftOn = eq(joinTable[joinColumn.name], leftReferencedColumn);
          const rightOn = eq(joinTable[inverseJoinColumn.name], rightReferencedColumn);

          const entries: Record<string, unknown>[] = onOrphanedLink
            ? await joinQb.leftJoin(leftTable, leftOn).leftJoin(rightTable, rightOn)
            : await joinQb.innerJoin(leftTable, leftOn).innerJoin(rightTable, rightOn);

          for (const entry of entries) {
            const link = buildJoinTableLink(entry);

            if (
              onOrphanedLink &&
              (entry[LEFT_EXISTS_ALIAS] == null || entry[RIGHT_EXISTS_ALIAS] == null)
            ) {
              onOrphanedLink(link);
            } else {
              yield link;
            }
          }
        }

        if (kind === 'relation.morph') {
          const morphTable = table(name);

          columns.left.ref = joinColumn.name;

          columns.right.ref = morphColumn.idColumn.name;
          columns.right.type = morphColumn.typeColumn.name;
          columns.right.field = 'field';
          columns.right.order = 'order';

          const validColumns = [
            columns.left.ref,
            columns.left.order,
            columns.right.ref,
            columns.right.type,
            columns.right.field,
            columns.right.order,
          ].filter((column: string | null | undefined) => column != null) as string[];

          // TODO: stream the query to improve performances
          const entries: Record<string, any>[] = await database()
            .select(Object.fromEntries(validColumns.map((column) => [column, morphTable[column]])))
            .from(morphTable);
          const morphLinks: ILink[] = [];

          for (const entry of entries) {
            if (columns.left.ref) {
              left.ref = entry[columns.left.ref];
            }

            if (columns.right.ref) {
              right.ref = entry[columns.right.ref];
            }

            if (columns.left.order) {
              left.pos = entry[columns.left.order as string];
            }

            if (columns.right.order) {
              right.pos = entry[columns.right.order as string];
            }

            if (columns.right.type) {
              right.type = entry[columns.right.type as string];
            }

            if (columns.right.field) {
              right.field = entry[columns.right.field as string];
            }

            morphLinks.push({
              kind,
              relation,
              left: clone(left as ILink['left']),
              right: clone(right as ILink['right']),
            });
          }

          yield* filterMorphLinksByTargetExistence(strapi, morphLinks, onOrphanedLink);
        }
      }

      if (attribute.morphColumn) {
        const { typeColumn, idColumn } = attribute.morphColumn;

        const ownerTable = table(metadata.tableName);

        const entries: Record<string, unknown>[] = await database()
          .select({
            id: ownerTable.id,
            [typeColumn.name]: ownerTable[typeColumn.name],
            [idColumn.name]: ownerTable[idColumn.name],
          })
          .from(ownerTable)
          .where(and(isNotNull(ownerTable[typeColumn.name]), isNotNull(ownerTable[idColumn.name])));
        const morphLinks: ILink[] = entries.map((entry: Record<string, unknown>) => ({
          kind,
          relation,
          left: { type: uid, ref: entry.id as number, field: fieldName },
          right: { type: entry[typeColumn.name] as string, ref: entry[idColumn.name] as number },
        }));

        yield* filterMorphLinksByTargetExistence(strapi, morphLinks, onOrphanedLink);
      }
    }

    async function* generateAll(uid: string): AsyncGenerator<ILink> {
      const metadata = strapi.db.metadata.get(uid);

      if (!metadata) {
        throw new Error(`No metadata found for ${uid}`);
      }

      const attributes = filterValidRelationalAttributes(metadata.attributes);

      for (const fieldName of Object.keys(attributes)) {
        for await (const link of generateAllForAttribute(uid, fieldName)) {
          yield link;
        }
      }
    }

    const insert = async (link: ILink) => {
      const { kind, left, right } = link;

      const metadata = strapi.db.metadata.get(left.type);
      const attribute = metadata.attributes[left.field];

      const payload = {};

      /**
       * This _should_ only happen for attributes that are added dynamically e.g. review-workflow stages
       * and a user is importing EE data into a CE project.
       */
      if (!attribute) {
        return;
      }

      if (attribute.type !== 'relation') {
        throw new Error(`Attribute ${left.field} is not a relation`);
      }

      if ('joinColumn' in attribute && attribute.joinColumn) {
        const joinColumnName = attribute.joinColumn.name;

        const ownerTable = table(metadata.tableName);

        await database()
          .update(ownerTable)
          .set({ [joinColumnName]: right.ref })
          .where(eq(ownerTable.id, left.ref));
      }

      if ('joinTable' in attribute && attribute.joinTable) {
        const { joinTable } = attribute;

        if (joinTable.joinColumn) {
          Object.assign(payload, { [joinTable.joinColumn.name]: left.ref });
        }

        const assignInverseColumn = () => {
          if ('inverseJoinColumn' in joinTable && joinTable.inverseJoinColumn) {
            Object.assign(payload, {
              [joinTable.inverseJoinColumn.name]: right.ref,
            });
          }
        };

        const assignOrderColumns = () => {
          if ('orderColumnName' in joinTable && joinTable.orderColumnName) {
            Object.assign(payload, { [joinTable.orderColumnName]: left.pos ?? null });
          }

          if ('inverseOrderColumnName' in joinTable && joinTable.inverseOrderColumnName) {
            Object.assign(payload, { [joinTable.inverseOrderColumnName]: right.pos ?? null });
          }
        };

        const assignMorphColumns = () => {
          if ('morphColumn' in joinTable && joinTable.morphColumn) {
            const { idColumn, typeColumn } = joinTable.morphColumn ?? {};

            if (idColumn) {
              Object.assign(payload, { [idColumn.name]: right.ref });
            }

            if (typeColumn) {
              Object.assign(payload, { [typeColumn.name]: right.type });
            }

            Object.assign(payload, { order: right.pos ?? null, field: right.field ?? null });
          }
        };

        if (kind === 'relation.basic' || kind === 'relation.circular') {
          assignInverseColumn();
        }

        if (kind === 'relation.morph') {
          assignMorphColumns();
        }

        assignOrderColumns();
        // The join table row is only written in a transaction (as before the Drizzle port)
        if (trx) {
          await database().insert(table(joinTable.name)).values(payload);
        }
      }

      if ('morphColumn' in attribute && attribute.morphColumn) {
        const { morphColumn } = attribute;

        const ownerTable = table(metadata.tableName);

        await database()
          .update(ownerTable)
          .set({
            [morphColumn.idColumn.name]: right.ref,
            [morphColumn.typeColumn.name]: right.type,
          })
          .where(eq(ownerTable.id, left.ref));
      }
    };

    return { generateAll, generateAllForAttribute, insert };
  };

  return query;
};

export const filterValidRelationalAttributes = (attributes: Record<string, any>) => {
  const isOwner = (attribute: any) => {
    return attribute.owner || (!attribute.mappedBy && !attribute.morphBy);
  };

  const isComponentLike = (attribute: any) => attribute.joinTable?.name.endsWith('_cmps');

  return Object.entries(attributes)
    .filter(([, attribute]) => {
      return attribute.type === 'relation' && isOwner(attribute) && !isComponentLike(attribute);
    })
    .reduce<Record<string, any>>((acc, [key, attribute]) => ({ ...acc, [key]: attribute }), {});
};

const getLinkKind = (attribute: any, uid: string): ILink['kind'] => {
  if (attribute.relation.startsWith('morph')) {
    return 'relation.morph';
  }

  if (attribute.target === uid) {
    return 'relation.circular';
  }

  return 'relation.basic';
};
