/**
 * Builds Drizzle relational query (RQB v2) relations from Strapi metadata.
 *
 * Following Payload's approach, join tables are never traversed with `through`: RQB can't order a
 * `through` relation by a column of the join table, and Strapi orders relations by the join
 * table's `*_ord` / `order` columns. Instead:
 *
 * - On the model's table, an attribute with a join table is a `many` relation to the join table
 *   rows (filtered by the join table's `on` conditions, e.g. a component's `field`).
 * - On the join table, each foreign-key column is a `one` relation to the table it references,
 *   keyed by the column name.
 *
 * Populate then reads `attribute -> join rows (ordered) -> target`, and flattens the result.
 *
 * Relation keys are prefixed with `@` (see `relationKey`), because Drizzle refuses a relation
 * named like a column of its table, and join tables name their relations after their columns.
 *
 * Polymorphic targets (morph columns, dynamic zones) can't be expressed as one relation, because
 * the target table depends on a type column. Their join rows are loaded through these relations
 * and the targets are loaded per type by the populate layer.
 */
import { defineRelations } from 'drizzle-orm';

import type { Metadata, Meta } from '../metadata';
import type { DrizzleTables } from './tables';

type RelationBuilder = any;

/** The RQB relation key for an attribute, or for a join table's foreign-key column */
export const relationKey = (name: string) => `@${name}`;

/**
 * Key of the relation from a join row to its target. Component join tables (`<owner>_cmps`) use
 * one `cmp_id` column for every component field, so the key names the target table too.
 */
export const joinTargetKey = (joinTable: { inverseJoinColumn: { name: string } }, table: string) =>
  relationKey(`${joinTable.inverseJoinColumn.name}:${table}`);

interface RelationSpec {
  table: string;
  key: string;
  kind: 'one' | 'many';
  from: string;
  target: string;
  to: string;
  where?: Record<string, unknown>;
}

/** Literal `on` conditions of a join table (`{ field: 'seo' }`), as an RQB filter */
const toFilter = (on: Record<string, unknown> | undefined) => {
  if (!on) {
    return undefined;
  }

  const filter: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(on)) {
    // `on` may hold functions for dynamic conditions; those are applied by the query layer
    if (typeof value !== 'function') {
      filter[column] = value;
    }
  }

  return Object.keys(filter).length > 0 ? filter : undefined;
};

const collectRelations = (metadata: Metadata): RelationSpec[] => {
  const specs: RelationSpec[] = [];
  const seen = new Set<string>();

  const add = (spec: RelationSpec) => {
    const id = `${spec.table}.${spec.key}`;
    if (!seen.has(id)) {
      seen.add(id);
      specs.push({ ...spec, key: relationKey(spec.key) });
    }
  };

  metadata.forEach((meta: Meta) => {
    for (const [name, attribute] of Object.entries(meta.attributes)) {
      if (attribute.type !== 'relation') {
        continue;
      }

      const attr = attribute as any;

      if (attr.joinTable) {
        const { joinTable } = attr;

        // owner -> join rows
        add({
          table: meta.tableName,
          key: name,
          kind: 'many',
          from: joinTable.joinColumn.referencedColumn,
          target: joinTable.name,
          to: joinTable.joinColumn.name,
          where: toFilter(joinTable.on),
        });

        // join row -> owner
        add({
          table: joinTable.name,
          key: joinTable.joinColumn.name,
          kind: 'one',
          from: joinTable.joinColumn.name,
          target: meta.tableName,
          to: joinTable.joinColumn.referencedColumn,
        });

        // join row -> target (not for morph join tables, whose target varies)
        if (joinTable.inverseJoinColumn && attr.target) {
          const targetMeta = metadata.get(attr.target);
          add({
            table: joinTable.name,
            key: `${joinTable.inverseJoinColumn.name}:${targetMeta.tableName}`,
            kind: 'one',
            from: joinTable.inverseJoinColumn.name,
            target: targetMeta.tableName,
            to: joinTable.inverseJoinColumn.referencedColumn,
          });
        }

        continue;
      }

      if (attr.joinColumn && attr.target) {
        const targetMeta = metadata.get(attr.target);
        const { name: column, referencedColumn } = attr.joinColumn;
        const single = ['oneToOne', 'manyToOne'].includes(attr.relation);

        add({
          table: meta.tableName,
          key: name,
          kind: single ? 'one' : 'many',
          from: column,
          target: targetMeta.tableName,
          to: referencedColumn,
        });
      }

      // morphOne / morphMany: the owner's id in the morph join table of the target model
      if (['morphOne', 'morphMany'].includes(attr.relation) && attr.target && attr.morphBy) {
        const targetMeta = metadata.get(attr.target);
        const morphAttribute = targetMeta.attributes[attr.morphBy] as any;

        // morphToMany: the join table rows whose `field` is this attribute
        if (morphAttribute?.joinTable) {
          const { joinTable } = morphAttribute;
          const { idColumn, typeColumn } = joinTable.morphColumn;

          add({
            table: meta.tableName,
            key: name,
            kind: 'many',
            from: idColumn.referencedColumn,
            target: joinTable.name,
            to: idColumn.name,
            where: { [typeColumn.name]: meta.uid, field: name },
          });
        }

        // morphToOne: the target rows whose morph columns point at this model
        if (morphAttribute?.morphColumn) {
          const { idColumn, typeColumn } = morphAttribute.morphColumn;

          add({
            table: meta.tableName,
            key: name,
            kind: 'many',
            from: idColumn.referencedColumn,
            target: targetMeta.tableName,
            to: idColumn.name,
            where: { [typeColumn.name]: meta.uid },
          });
        }
      }
    }
  });

  return specs;
};

export const buildDrizzleRelations = (metadata: Metadata, tables: DrizzleTables) => {
  const specs = collectRelations(metadata).filter(
    (spec) => tables[spec.table] && tables[spec.target]
  );

  return defineRelations(tables as any, (r: RelationBuilder): any => {
    const config: Record<string, Record<string, unknown>> = {};

    for (const spec of specs) {
      const source = r[spec.table];
      const target = r[spec.target];
      if (!source?.[spec.from] || !target?.[spec.to]) {
        continue;
      }

      config[spec.table] ??= {};
      config[spec.table][spec.key] = r[spec.kind][spec.target]({
        from: source[spec.from],
        to: target[spec.to],
        // two relations between the same pair of tables need distinct aliases
        alias: `${spec.table}.${spec.key}`,
        ...(spec.where ? { where: spec.where } : {}),
      });
    }

    return config;
  });
};
