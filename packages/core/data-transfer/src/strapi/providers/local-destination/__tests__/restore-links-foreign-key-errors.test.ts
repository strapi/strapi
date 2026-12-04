import { Writable } from 'stream';
import type { Core } from '@strapi/types';

import { createLinksWriteStream, isForeignKeyConstraintError } from '../strategies/restore/links';
import type { ILink, Transaction } from '../../../../../types';

const insert = jest.fn();

jest.mock('../../../queries/link', () => ({
  createLinkQuery: jest.fn(() => () => ({ insert })),
}));

// Shapes taken from the errors each driver throws on a foreign key violation.
const mysqlFkError = () =>
  Object.assign(
    new Error(
      'insert into `articles_tags_lnk` (`article_id`, `tag_id`) values (1, 999) - Cannot add or update a child row: a foreign key constraint fails (`strapi`.`articles_tags_lnk`, CONSTRAINT `articles_tags_lnk_ifk` FOREIGN KEY (`tag_id`) REFERENCES `tags` (`id`) ON DELETE CASCADE)'
    ),
    { code: 'ER_NO_REFERENCED_ROW_2', errno: 1452, sqlState: '23000' }
  );

const pgFkError = () =>
  Object.assign(
    new Error(
      'insert into "articles_tags_lnk" ("article_id", "tag_id") values ($1, $2) - insert or update on table "articles_tags_lnk" violates foreign key constraint "articles_tags_lnk_ifk"'
    ),
    { code: '23503', severity: 'ERROR' }
  );

const sqliteFkError = () =>
  Object.assign(new Error('FOREIGN KEY constraint failed'), {
    code: 'SQLITE_CONSTRAINT_FOREIGNKEY',
  });

describe('isForeignKeyConstraintError', () => {
  test('recognises a mysql2 ER_NO_REFERENCED_ROW_2 error', () => {
    expect(isForeignKeyConstraintError(mysqlFkError())).toBe(true);
  });

  test('recognises a mysql error by errno alone', () => {
    const error = Object.assign(new Error('Cannot add or update a child row'), {
      code: 'SOMETHING_ELSE',
      errno: 1452,
    });
    expect(isForeignKeyConstraintError(error)).toBe(true);
  });

  test('recognises a mysql ER_NO_REFERENCED_ROW (1216) error', () => {
    const error = Object.assign(new Error('Cannot add or update a child row'), {
      code: 'ER_NO_REFERENCED_ROW',
      errno: 1216,
    });
    expect(isForeignKeyConstraintError(error)).toBe(true);
  });

  test('recognises a pg 23503 error', () => {
    expect(isForeignKeyConstraintError(pgFkError())).toBe(true);
  });

  test('recognises a sqlite SQLITE_CONSTRAINT_FOREIGNKEY error', () => {
    expect(isForeignKeyConstraintError(sqliteFkError())).toBe(true);
  });

  test('recognises a sqlite error with a generic constraint code by its message', () => {
    const error = Object.assign(new Error('SQLITE_CONSTRAINT: FOREIGN KEY constraint failed'), {
      code: 'SQLITE_CONSTRAINT',
    });
    expect(isForeignKeyConstraintError(error)).toBe(true);
  });

  test('does not treat other errors as foreign key violations', () => {
    const mysqlDuplicate = Object.assign(new Error("Duplicate entry '1-2' for key 'PRIMARY'"), {
      code: 'ER_DUP_ENTRY',
      errno: 1062,
    });
    const pgUnique = Object.assign(new Error('duplicate key value violates unique constraint'), {
      code: '23505',
    });
    const sqliteUnique = Object.assign(new Error('UNIQUE constraint failed: t.id'), {
      code: 'SQLITE_CONSTRAINT_UNIQUE',
    });

    expect(isForeignKeyConstraintError(mysqlDuplicate)).toBe(false);
    expect(isForeignKeyConstraintError(pgUnique)).toBe(false);
    expect(isForeignKeyConstraintError(sqliteUnique)).toBe(false);
    expect(isForeignKeyConstraintError(new Error('boom'))).toBe(false);
  });
});

describe('createLinksWriteStream foreign key handling per dialect', () => {
  beforeEach(() => {
    insert.mockReset();
    insert.mockResolvedValue(undefined);
  });

  const createStrapi = (client: string) =>
    ({
      db: {
        dialect: { client },
        metadata: { get: () => ({ attributes: {} }) },
      },
    }) as unknown as Core.Strapi;

  const transaction = {
    attach: jest.fn(async (callback: (trx?: unknown) => unknown) => {
      const trx = { raw: jest.fn().mockResolvedValue({ rows: [] }) };
      return callback(trx);
    }),
    end: jest.fn(),
    rollback: jest.fn(),
  } as unknown as Transaction;

  const createLink = (): ILink => ({
    kind: 'relation.basic',
    relation: 'manyToMany',
    left: { type: 'api::article.article', ref: 1, field: 'tags' },
    right: { type: 'api::tag.tag', ref: 999 },
  });

  const writeLink = (stream: Writable, link: ILink) =>
    new Promise<void>((resolve, reject) => {
      stream.once('error', reject);
      stream.write(link, (error) => (error ? reject(error) : resolve()));
    });

  const mapID = (_uid: string, id: number) => id;

  test.each([
    ['mysql', mysqlFkError],
    ['postgres', pgFkError],
    ['sqlite', sqliteFkError],
  ])('skips the link on a %s foreign key violation and keeps going', async (client, makeError) => {
    const onWarning = jest.fn();
    insert.mockRejectedValueOnce(makeError());

    const stream = createLinksWriteStream(mapID, createStrapi(client), transaction, onWarning);
    await writeLink(stream, createLink());
    await writeLink(stream, createLink());

    expect(insert).toHaveBeenCalledTimes(2);
    expect(onWarning).toHaveBeenCalledTimes(1);
    expect(onWarning).toHaveBeenCalledWith(expect.stringContaining('foreign key constraint'));
  });

  test('still propagates non foreign key mysql errors', async () => {
    const error = Object.assign(new Error("Duplicate entry '1-999' for key 'PRIMARY'"), {
      code: 'ER_DUP_ENTRY',
      errno: 1062,
    });
    insert.mockRejectedValueOnce(error);

    const stream = createLinksWriteStream(mapID, createStrapi('mysql'), transaction, jest.fn());
    await expect(writeLink(stream, createLink())).rejects.toBe(error);
  });
});
