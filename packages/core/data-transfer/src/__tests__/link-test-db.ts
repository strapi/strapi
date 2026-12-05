/**
 * A temporary SQLite database with the relation shapes link queries handle: a join table
 * (`chapter.nodes`), a join column (`article.author`), a morph column (`article.target`) and a
 * morph join table (`file.related`). Used to run link queries on a real database, on both engines.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database, drizzleOrm } from '@strapi/database';
import type { Core, UID } from '@strapi/types';

const { sql } = drizzleOrm;

export const CHAPTER: UID.ContentType = 'api::chapter.chapter';
export const NODE: UID.ContentType = 'api::node.node';
export const AUTHOR: UID.ContentType = 'api::author.author';
export const ARTICLE: UID.ContentType = 'api::article.article';
export const FILE: UID.ContentType = 'plugin::upload.file';

const models = [
  {
    uid: CHAPTER,
    tableName: 'dt_chapters',
    singularName: 'chapter',
    attributes: {
      id: { type: 'increments' },
      nodes: { type: 'relation', relation: 'manyToMany', target: NODE, inversedBy: 'chapters' },
    },
  },
  {
    uid: NODE,
    tableName: 'dt_nodes',
    singularName: 'node',
    attributes: {
      id: { type: 'increments' },
      chapters: { type: 'relation', relation: 'manyToMany', target: CHAPTER, mappedBy: 'nodes' },
    },
  },
  {
    uid: AUTHOR,
    tableName: 'dt_authors',
    singularName: 'author',
    attributes: { id: { type: 'increments' } },
  },
  {
    uid: ARTICLE,
    tableName: 'dt_articles',
    singularName: 'article',
    attributes: {
      id: { type: 'increments' },
      documentId: { type: 'string' },
      author: { type: 'relation', relation: 'manyToOne', target: AUTHOR, useJoinTable: false },
      target: { type: 'relation', relation: 'morphToOne' },
    },
  },
  {
    uid: FILE,
    tableName: 'dt_files',
    singularName: 'file',
    attributes: {
      id: { type: 'increments' },
      related: { type: 'relation', relation: 'morphToMany' },
    },
  },
];

const silentLogger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

export type Engine = 'knex' | 'drizzle';

export interface LinkTestDb {
  db: Database;
  strapi: Core.Strapi;
  /** Inserts rows in a table as they are, without checking foreign keys */
  insert(tableName: string, rows: Record<string, unknown>[]): Promise<void>;
  /** All rows of a table, ordered by id */
  rows(tableName: string): Promise<Record<string, unknown>[]>;
  destroy(): Promise<void>;
}

export const createLinkTestDb = async (engine: Engine): Promise<LinkTestDb> => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-data-transfer-links-'));
  const db = new Database({
    connection: {
      client: 'sqlite',
      connection: { filename: path.join(dir, 'data.db') },
      useNullAsDefault: true,
    },
    settings: { engine, migrations: { dir: path.join(dir, 'migrations') } },
    logger: silentLogger,
  } as any);

  await db.init({ models: structuredClone(models) as any });
  await db.schema.sync();

  // `article.localizations`: a join column referencing a non-unique column (as i18n's
  // `document_id`). Added once the schema exists: it has no column or foreign key of its own.
  db.metadata.get(ARTICLE).attributes.localizations = {
    type: 'relation',
    relation: 'oneToMany',
    target: ARTICLE,
    owner: true,
    joinColumn: { name: 'document_id', referencedColumn: 'document_id' },
  } as any;

  const run = (query: ReturnType<typeof sql>) => (db.drizzle() as any).run(query);

  return {
    db,
    strapi: { db } as unknown as Core.Strapi,
    async insert(tableName, rows) {
      await run(sql`pragma foreign_keys = off`);
      try {
        await db.drizzle().insert(db.table(tableName)).values(rows);
      } finally {
        await run(sql`pragma foreign_keys = on`);
      }
    },
    async rows(tableName) {
      const table = db.table(tableName) as any;
      return db.drizzle().select().from(table).orderBy(table.id);
    },
    async destroy() {
      await db.destroy();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
};
