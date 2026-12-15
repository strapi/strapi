// The database reset of these tests (utils/db-reset.ts) is what this file tests: it reads and
// writes the tables with knex, in the server (server/db-reset-probe.js).
import path from 'node:path';

import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldComponent,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { setupApp, type TestApp } from '../../helpers';
import { scaffoldDatabaseReset, withDatabaseReset } from './utils/db-reset';

const ENTRY_UID: UID.ContentType = 'api::reset-entry.reset-entry';
const NOTE_UID: UID.ContentType = 'api::reset-note.reset-note';
const TAG_UID: UID.Component = 'reset.tag';

const TABLES = {
  entries: 'reset_entries',
  /** The component links of the entries: `entity_id` references an entry, on delete cascade. */
  links: 'reset_entries_cmps',
  tags: 'components_reset_tags',
  notes: 'reset_notes',
};

const OBJECT_META = { nested: { list: [1, 'two', null, true], empty: {} }, text: 'é ✓ "quoted"' };
const ARRAY_META = [{ a: 1 }, [2, 3], 'x', null, []];

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

let ctx: TestApp;

const PROBE = 'db-reset-probe';

const readTables = () =>
  runInServer<Tables>(ctx.server, PROBE, 'readTables', { tables: Object.values(TABLES) });

const deleteRows = (table: string, where: Row) =>
  runInServer(ctx.server, PROBE, 'deleteRows', { table, where });

const sizes = (tables: Tables) => Object.values(tables).map((rows) => rows.length);

/** A row in each table: an entry with its component, and a note. */
const writeOneOfEach = async () => {
  await documents(ctx.server, ENTRY_UID, 'create', {
    data: { title: 'new', meta: { new: true }, tag: { label: 'new' } },
  });
  await queryDb(ctx.server, NOTE_UID, 'create', { data: { title: 'new' } });
};

/** The seeded entries: `object`, then `array`. */
const seededEntryIds = (): Data.ID[] =>
  ctx.seeded.entries.filter(({ uid }) => uid === ENTRY_UID).map(({ id }) => id);

/** Writes the entries table only. */
const renameEntry = async () => {
  await queryDb(ctx.server, ENTRY_UID, 'update', {
    where: { id: seededEntryIds()[0] },
    data: { title: 'renamed' },
  });
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'db-reset',
    scaffold(app) {
      scaffoldDatabaseReset(app);
      scaffoldServerScript(app, path.join(__dirname, 'server/db-reset-probe.js'));
      scaffoldComponent(app, { uid: TAG_UID, attributes: { label: { type: 'string' } } });
      scaffoldContentType(app, {
        singularName: 'reset-entry',
        pluralName: 'reset-entries',
        attributes: {
          title: { type: 'string' },
          meta: { type: 'json' },
          tag: { type: 'component', component: TAG_UID, repeatable: false },
        },
      });
      scaffoldContentType(app, {
        singularName: 'reset-note',
        attributes: { title: { type: 'string' } },
      });
    },
    seed: {
      entries: [
        { uid: ENTRY_UID, data: { title: 'object', meta: OBJECT_META, tag: { label: 'a' } } },
        { uid: ENTRY_UID, data: { title: 'array', meta: ARRAY_META, tag: { label: 'b' } } },
        { uid: NOTE_UID, data: { title: 'note' } },
      ],
    },
  });
});

afterAll(stopAllServers);

test('undoes the rows a passing test writes', async () => {
  const before = await readTables();

  await withDatabaseReset(ctx.server, async () => {
    await writeOneOfEach();
    expect(sizes(await readTables())).toEqual(sizes(before).map((size) => size + 1));
  });

  expect(await readTables()).toEqual(before);
});

test('undoes the rows a failing test writes, and fails with its error', async () => {
  const before = await readTables();
  const failure = new Error('The test failed');

  await expect(
    withDatabaseReset(ctx.server, async () => {
      await writeOneOfEach();
      expect(sizes(await readTables())).toEqual(sizes(before).map((size) => size + 1));
      throw failure;
    })
  ).rejects.toBe(failure);

  expect(await readTables()).toEqual(before);
});

test('puts back a deleted row with the rows its foreign keys cascaded to', async () => {
  const before = await readTables();
  const [id] = seededEntryIds();
  const linksOf = (tables: Tables) =>
    tables[TABLES.links].filter(({ entity_id: entityId }) => entityId === id);
  expect(linksOf(before)).toHaveLength(1);

  await withDatabaseReset(ctx.server, async () => {
    await deleteRows(TABLES.entries, { id });
    // The database deleted the link, not Strapi
    expect(linksOf(await readTables())).toHaveLength(0);
  });

  expect(await readTables()).toEqual(before);
});

test('puts back the rows that point to a table it writes back', async () => {
  const before = await readTables();
  expect(before[TABLES.links]).not.toHaveLength(0);

  // Only the entries table is written, but emptying it to write it back deletes the links
  await withDatabaseReset(ctx.server, renameEntry);

  expect(await readTables()).toEqual(before);
});

test('keeps a delete made between two tests, cascades included', async () => {
  // A fixture written before a test, then copied by the reset of that test
  const fixture = await documents<{ id: Data.ID }>(ctx.server, ENTRY_UID, 'create', {
    data: { title: 'fixture', tag: { label: 'fixture' } },
  });
  await withDatabaseReset(ctx.server, () => {});
  // Deleted before the next test: the database deletes its link
  await deleteRows(TABLES.entries, { id: fixture.id });
  const before = await readTables();

  await withDatabaseReset(ctx.server, renameEntry);

  expect(await readTables()).toEqual(before);
});

// mysql2 reads JSON columns parsed, and the reset writes them back as JSON text. Strapi reads
// Postgres jsonb as text, and SQLite has no JSON type.
test('puts JSON values back as they were', async () => {
  const ids = seededEntryIds();
  const before = await readTables();

  await withDatabaseReset(ctx.server, async () => {
    await queryDb(ctx.server, ENTRY_UID, 'updateMany', {
      where: { id: { $in: ids } },
      data: { meta: { changed: true } },
    });
  });

  expect(await readTables()).toEqual(before);
  const entries = await queryDb<Array<{ meta: unknown }>>(ctx.server, ENTRY_UID, 'findMany', {
    where: { id: { $in: ids } },
    orderBy: 'id',
  });
  expect(entries.map(({ meta }) => meta)).toEqual([OBJECT_META, ARRAY_META]);
});

test('puts scalar JSON values back as they were', async () => {
  // JSON text: Strapi writes strings as they are
  for (const meta of ['42', 'true', '"quoted"', 'null']) {
    await documents(ctx.server, ENTRY_UID, 'create', { data: { title: 'scalar', meta } });
  }

  try {
    const before = await readTables();

    await withDatabaseReset(ctx.server, renameEntry);

    expect(await readTables()).toEqual(before);
  } finally {
    await deleteRows(TABLES.entries, { title: 'scalar' });
  }
});

test('does not write back a table the test did not write', async () => {
  const sentinel = { document_id: 'db-reset-sentinel', title: 'sentinel' };

  try {
    await withDatabaseReset(ctx.server, async () => {
      // Unseen by the reset: writing the notes back from its copy would drop it
      await runInServer(ctx.server, PROBE, 'insertUnseen', { table: TABLES.notes, row: sentinel });
      await renameEntry();
    });

    expect((await readTables())[TABLES.notes]).toContainEqual(expect.objectContaining(sentinel));
  } finally {
    await deleteRows(TABLES.notes, { document_id: sentinel.document_id });
  }
});

test('undoes a statement it cannot read the table of', async () => {
  const before = await readTables();

  await withDatabaseReset(ctx.server, async () => {
    await runInServer(ctx.server, PROBE, 'insertAfterComment', {
      table: TABLES.notes,
      row: { document_id: 'db-reset-raw', title: 'raw' },
    });
    expect((await readTables())[TABLES.notes]).toHaveLength(before[TABLES.notes].length + 1);
  });

  expect(await readTables()).toEqual(before);
});

// Known limit: tests can't expect the ids of the rows they create
test('does not reset sequences: an id used by an undone write is not given again', async () => {
  const createNote = () =>
    queryDb<{ id: Data.ID }>(ctx.server, NOTE_UID, 'create', { data: { title: 'new' } });
  let undoneId: Data.ID | undefined;

  await withDatabaseReset(ctx.server, async () => {
    undoneId = (await createNote()).id;
  });

  await withDatabaseReset(ctx.server, async () => {
    expect(Number((await createNote()).id)).toBeGreaterThan(Number(undoneId));
  });
});
