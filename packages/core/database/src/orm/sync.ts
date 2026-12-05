/**
 * Schema synchronisation, implemented with drizzle-kit.
 *
 * Strapi stores the schema it last applied (`strapi_database_schema`). A sync diffs that stored
 * schema against the new one, both turned into Drizzle snapshots, and runs the SQL drizzle-kit
 * generates. The live database is not introspected, so tables Strapi does not track (a user's
 * own tables, other tools' tables) are never touched, as before.
 *
 * Nothing outside this file knows drizzle-kit exists: callers get the `SchemaSync` interface,
 * which takes and returns Strapi types only.
 */
import type { ForeignKey, Index, Schema } from '../schema/types';
import { buildDrizzleTables, type OrmDialect } from './tables';

export interface SchemaSyncOptions {
  dialect: OrmDialect;
  schemaName?: string;
  /**
   * Drop tables, columns, indexes and foreign keys that are no longer in the schema.
   * Maps to Strapi's `settings.forceMigration`.
   */
  allowDataLoss: boolean;
}

/**
 * A table that must survive even when it leaves the schema, for example an Enterprise Edition
 * table kept after a downgrade (core store key `persisted_tables`). It is still dropped when a
 * table it depends on is dropped.
 */
export interface ProtectedTable {
  name: string;
  dependsOn?: Array<{ name: string }>;
}

export interface PlanOptions {
  protectedTables?: ProtectedTable[];
}

export interface SchemaSync {
  /**
   * The SQL statements that turn a database built from `from` into one built from `to`.
   * Without `from`, the statements create every table of `to`.
   */
  plan(from: Schema | undefined, to: Schema, options?: PlanOptions): Promise<string[]>;
}

/** Strapi's own bookkeeping tables: never dropped */
const RESERVED_TABLE_NAMES = [
  'strapi_migrations',
  'strapi_migrations_internal',
  'strapi_database_schema',
];

/**
 * Without `forceMigration`, Strapi never drops tables, columns, indexes or foreign keys that
 * disappeared from the schema; it only stops tracking them. Keeping them in the target schema
 * makes drizzle-kit leave them alone.
 */
const retainRemovedEntities = (from: Schema, to: Schema): Schema => {
  const tables = to.tables.map((table) => {
    const previous = from.tables.find((t) => t.name === table.name);
    if (!previous) {
      return table;
    }

    const keep = <T extends { name: string }>(current: T[], before: T[]) => [
      ...current,
      ...before.filter((item) => !current.some((c) => c.name === item.name)),
    ];

    return {
      ...table,
      columns: keep(table.columns, previous.columns),
      indexes: keep(table.indexes, previous.indexes),
      foreignKeys: keep(table.foreignKeys, previous.foreignKeys),
    };
  });

  const removedTables = from.tables.filter((t) => !to.tables.some((c) => c.name === t.name));

  return { tables: [...tables, ...removedTables] };
};

/**
 * With `forceMigration`, removed tables are dropped, except reserved and protected tables. A
 * protected table that depends on a dropped table is dropped with it.
 */
const retainProtectedTables = (
  from: Schema,
  to: Schema,
  protectedTables: ProtectedTable[]
): Schema => {
  const removed = from.tables.filter((t) => !to.tables.some((c) => c.name === t.name));
  const protectedNames = new Set([...RESERVED_TABLE_NAMES, ...protectedTables.map((t) => t.name)]);
  const dropped = new Set(removed.filter((t) => !protectedNames.has(t.name)).map((t) => t.name));

  for (const table of protectedTables) {
    if (table.dependsOn?.some((dependency) => dropped.has(dependency.name))) {
      dropped.add(table.name);
    }
  }

  return { tables: [...to.tables, ...removed.filter((t) => !dropped.has(t.name))] };
};

type Kit = {
  generateDrizzleJson(imports: Record<string, unknown>, ...rest: unknown[]): Promise<unknown>;
  generateMigration(prev: never, cur: never, options?: { hints?: unknown[] }): Promise<string[]>;
};

const loadKit = async (dialect: OrmDialect): Promise<Kit> => {
  switch (dialect) {
    case 'sqlite':
      return (await import('drizzle-kit/payload/sqlite')) as unknown as Kit;
    case 'postgres':
      return (await import('drizzle-kit/payload/postgres')) as unknown as Kit;
    case 'mysql':
      return (await import('drizzle-kit/payload/mysql')) as unknown as Kit;
    default:
      throw new Error(`Unsupported dialect ${dialect satisfies never}`);
  }
};

interface MissingHint {
  type: 'rename_or_create' | 'confirm_data_loss';
  kind: string;
  entity: unknown;
}

const isMissingHintsError = (error: unknown): error is { missingHints: MissingHint[] } =>
  typeof error === 'object' &&
  error !== null &&
  Array.isArray((error as { missingHints?: unknown }).missingHints);

/**
 * drizzle-kit wraps each SQLite table rebuild in `PRAGMA foreign_keys=OFF` / `ON`. Strapi turns
 * foreign keys off for the whole schema update (`dialect.startSchemaUpdate()`), and the `ON`
 * after a rebuild would turn them back on for the statements after it: dropping a table then
 * checks the link tables that reference it, and fails when another table they reference was
 * dropped before.
 */
const isForeignKeysPragma = (statement: string) =>
  /^\s*pragma\s+foreign_keys\s*=\s*(on|off)\s*;?\s*$/i.test(statement);

/**
 * Postgres drops the constraints and indexes on a column with the column. drizzle-kit may drop
 * the column first and then the constraint (a link table whose unique constraint covers the
 * column of a retargeted relation), so on Postgres the drop of a constraint or an index that is
 * already gone is skipped.
 */
const dropIfExists = (statement: string) =>
  statement
    .replace(/^(ALTER TABLE .+ DROP CONSTRAINT )(?!IF EXISTS )/i, '$1IF EXISTS ')
    .replace(
      /^(DROP INDEX )(?!IF EXISTS )(CONCURRENTLY )?/i,
      (_m, drop, concurrently = '') => `${drop}${concurrently}IF EXISTS `
    );

/**
 * drizzle-kit writes the foreign keys of a MySQL table it creates next to an existing table
 * inline, in the CREATE TABLE, and leaves out their ON DELETE / ON UPDATE (its ALTER TABLE form
 * keeps them). A link table would then lose its ON DELETE CASCADE, and deleting an entry would
 * fail on its links. The actions are taken from the schema and added back.
 */
const withInlineForeignKeyActions = (statement: string, schema: Schema): string => {
  if (!/^CREATE TABLE/i.test(statement)) {
    return statement;
  }

  const actions = new Map(
    schema.tables.flatMap((table) => table.foreignKeys).map((fk) => [fk.name, fk])
  );

  return statement.replace(
    /(CONSTRAINT `([^`]+)` FOREIGN KEY \([^)]*\) REFERENCES `[^`]+`\([^)]*\))(?! ON )/g,
    (constraint: string, _whole: string, name: string) => {
      const fk = actions.get(name);
      const onDelete = fk?.onDelete ? ` ON DELETE ${fk.onDelete.toUpperCase()}` : '';
      const onUpdate = fk?.onUpdate ? ` ON UPDATE ${fk.onUpdate.toUpperCase()}` : '';
      return `${constraint}${onDelete}${onUpdate}`;
    }
  );
};

const adjustStatements = (dialect: OrmDialect, statements: string[], target: Schema): string[] => {
  switch (dialect) {
    case 'sqlite':
      return statements.filter((statement) => !isForeignKeysPragma(statement));
    case 'postgres':
      return statements.map(dropIfExists);
    case 'mysql':
      return statements.map((statement) => withInlineForeignKeyActions(statement, target));
    default:
      return statements;
  }
};

/**
 * Marks a statement whose failure because its object does not exist is expected: the database
 * may or may not have created that object. See `isOptionalStatement`.
 */
export const OPTIONAL_STATEMENT = '/* strapi:optional */ ';

export const isOptionalStatement = (statement: string) => statement.startsWith(OPTIONAL_STATEMENT);

const sameForeignKey = (a: ForeignKey, b: ForeignKey) =>
  a.referencedTable === b.referencedTable &&
  a.columns.join() === b.columns.join() &&
  a.referencedColumns.join() === b.referencedColumns.join() &&
  (a.onDelete ?? '').toUpperCase() === (b.onDelete ?? '').toUpperCase() &&
  (a.onUpdate ?? '').toUpperCase() === (b.onUpdate ?? '').toUpperCase();

const sameIndex = (a: Index, b: Index) =>
  a.columns.join() === b.columns.join() && (a.type ?? '') === (b.type ?? '');

/**
 * drizzle-kit's MySQL diff matches foreign keys and indexes by name only: one that keeps its
 * name but changes (a link table column retargeted to another type) is left as it was, and one
 * on a column that is dropped blocks the drop ("needed in a foreign key constraint"). On MySQL,
 * these are dropped first, foreign keys before indexes, and taken out of the previous schema so
 * that drizzle-kit creates them again as the target defines them.
 */
const detachChangedConstraints = (
  previous: Schema,
  target: Schema
): { previous: Schema; statements: string[] } => {
  const statements: string[] = [];
  const indexDrops: string[] = [];
  const targets = new Map(target.tables.map((table) => [table.name, table]));

  const tables = previous.tables.map((table) => {
    const next = targets.get(table.name);
    if (!next) {
      return table;
    }

    const kept = new Set(next.columns.map((column) => column.name));
    const touchesDropped = (columns: string[]) => columns.some((column) => !kept.has(column));
    const foreignKeyNames = new Set(table.foreignKeys.map((fk) => fk.name));

    // the implicit index of a foreign key is MySQL's own: it goes with the foreign key
    const changedIndexes = table.indexes.filter((index) => {
      if (foreignKeyNames.has(index.name)) {
        return false;
      }
      const wanted = next.indexes.find((other) => other.name === index.name);
      return wanted ? !sameIndex(index, wanted) : touchesDropped(index.columns);
    });

    const changedForeignKeys = table.foreignKeys.filter((fk) => {
      // MySQL may back any foreign key with an index that is dropped: they all go first then
      if (changedIndexes.length > 0) {
        return true;
      }
      const wanted = next.foreignKeys.find((other) => other.name === fk.name);
      return wanted ? !sameForeignKey(fk, wanted) : touchesDropped(fk.columns);
    });

    for (const fk of changedForeignKeys) {
      statements.push(`ALTER TABLE \`${table.name}\` DROP FOREIGN KEY \`${fk.name}\`;`);
    }
    // MySQL created an index named after the foreign key unless another index could serve it.
    // Left in place, it would clash with the index of the foreign key created again.
    for (const fk of changedForeignKeys) {
      statements.push(
        `${OPTIONAL_STATEMENT}ALTER TABLE \`${table.name}\` DROP INDEX \`${fk.name}\`;`
      );
    }
    for (const index of changedIndexes) {
      indexDrops.push(`ALTER TABLE \`${table.name}\` DROP INDEX \`${index.name}\`;`);
    }

    const detached = new Set([...changedForeignKeys, ...changedIndexes].map((item) => item.name));
    return {
      ...table,
      foreignKeys: table.foreignKeys.filter((fk) => !detached.has(fk.name)),
      // a detached foreign key's implicit index stays MySQL's: drizzle-kit must not drop it
      indexes: table.indexes.filter((index) => !detached.has(index.name)),
    };
  });

  return { previous: { tables }, statements: [...statements, ...indexDrops] };
};

/** Bounded, so a hint drizzle-kit keeps asking for can't loop forever */
const MAX_HINT_ROUNDS = 10;

export const createSchemaSync = (options: SchemaSyncOptions): SchemaSync => {
  const { dialect, schemaName, allowDataLoss } = options;

  const snapshot = async (kit: Kit, schema: Schema) => {
    const tables = buildDrizzleTables(schema, { dialect, schemaName });
    if (dialect === 'postgres') {
      return kit.generateDrizzleJson(tables, undefined, [schemaName ?? 'public']);
    }
    return kit.generateDrizzleJson(tables);
  };

  return {
    async plan(from, to, planOptions = {}) {
      const kit = await loadKit(dialect);
      const previous = from ?? { tables: [] };
      const target = allowDataLoss
        ? retainProtectedTables(previous, to, planOptions.protectedTables ?? [])
        : retainRemovedEntities(previous, to);
      const detached =
        dialect === 'mysql'
          ? detachChangedConstraints(previous, target)
          : { previous, statements: [] };
      const prev = await snapshot(kit, detached.previous);
      const cur = await snapshot(kit, target);

      // drizzle-kit asks before it renames anything or changes a type in a lossy way. Strapi never
      // renames implicitly (renames go through migrations), so "rename or create?" is always
      // answered with "create". Type changes were always applied, so they are confirmed; drops
      // are already filtered out above when data loss is not allowed.
      const hints: unknown[] = [];

      for (let round = 0; round < MAX_HINT_ROUNDS; round += 1) {
        try {
          const statements = await kit.generateMigration(prev as never, cur as never, { hints });
          return [...detached.statements, ...adjustStatements(dialect, statements, target)];
        } catch (error) {
          if (!isMissingHintsError(error)) {
            throw error;
          }

          for (const missing of error.missingHints) {
            hints.push(
              missing.type === 'rename_or_create'
                ? { type: 'create', kind: missing.kind, entity: missing.entity }
                : { type: 'confirm_data_loss', kind: missing.kind, entity: missing.entity }
            );
          }
        }
      }

      throw new Error('drizzle-kit kept asking for schema hints; giving up');
    },
  };
};
