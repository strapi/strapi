/**
 * Integration test: retargeting a relation in the Content-Type Builder while keeping its field
 * name and its counterpart name writes a valid owner and inverse pair, the app boots on it, and
 * attributes of the old target type that are not the other side keep their schema and links.
 */
import fs from 'node:fs';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { documents, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';
import type { Data, UID } from '@strapi/types';

import { createContentAPIClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq, type RqResponse } from '../content-manager/utils/rq';
import { bootId, createAdminRq, ignoreSchemaFileChanges, waitForRestart } from './utils/restart';

const SHELF_UID: UID.ContentType = 'api::rt-shelf.rt-shelf';
const BOOKCASE_UID: UID.ContentType = 'api::rt-bookcase.rt-bookcase';
const BOOK_UID: UID.ContentType = 'api::rt-book.rt-book';
const MAGAZINE_UID: UID.ContentType = 'api::rt-magazine.rt-magazine';
const TYPE_FOLDERS = ['rt-book', 'rt-bookcase', 'rt-shelf', 'rt-magazine'];
const COMPONENT_CATEGORY = 'rt-parts';

const SCRIPT = 'relation-retarget';

type Attributes = Record<string, Record<string, unknown>>;

interface Schema {
  attributes: Attributes;
  [key: string]: unknown;
}

interface Doc {
  documentId: Data.DocumentID;
  [key: string]: unknown;
}

let ctx: TestApp;
let rq: Rq;
let contentAPI: Rq;
let bootBeforeWrite: string | undefined;

/** Boots a new instance, after `beforeStart` ran on the stopped app. */
const restart = async (beforeStart?: () => void) => {
  await ctx.server.restart({ beforeStart });
  rq = await createAdminRq(ctx.server);
};

/** Waits for the restart of a Content-Type Builder write that was saved. */
const waitForSave = async () => {
  rq = await waitForRestart(ctx.server, bootBeforeWrite);
};

const updateSchema = async (data: Record<string, unknown>) => {
  bootBeforeWrite = await bootId(ctx.server);

  return rq({ method: 'POST', url: '/content-type-builder/update-schema', body: { data } });
};

const relation = (relationKind: string, target: UID.ContentType, targetAttribute?: string) => ({
  type: 'relation',
  relation: relationKind,
  target,
  ...(targetAttribute === undefined ? {} : { targetAttribute }),
});

const contentType = (
  action: string,
  singularName: string,
  attributes: Array<Record<string, unknown>>
) => ({
  action,
  uid: `api::${singularName}.${singularName}`,
  displayName: singularName,
  singularName,
  pluralName: `${singularName}s`,
  kind: 'collectionType',
  draftAndPublish: false,
  attributes,
});

const attribute = (action: string, name: string, properties: Record<string, unknown>) => ({
  action,
  name,
  properties,
});

const nameAttribute = (action: string, name: string) => attribute(action, name, { type: 'string' });

const loadedContentType = async (uid: UID.ContentType) =>
  (
    await runInServer<{ value?: { attributes: Attributes } }>(ctx.server, SCRIPT, 'contentType', {
      uid,
    })
  ).value;

const attributesOf = async (uid: UID.ContentType) => {
  const loaded = await loadedContentType(uid);

  if (!loaded) {
    throw new Error(`${uid} is not loaded`);
  }

  return loaded.attributes;
};

/** Creates Book (`shelf` owns Shelf.books), Bookcase and Shelf, then restarts. */
const createTypes = async (shelfBooksOptions: Record<string, unknown> = {}) => {
  const created = await updateSchema({
    contentTypes: [
      contentType('create', 'rt-book', [
        nameAttribute('create', 'title'),
        attribute('create', 'shelf', relation('manyToOne', SHELF_UID, 'books')),
      ]),
      contentType('create', 'rt-bookcase', [nameAttribute('create', 'name')]),
      contentType('create', 'rt-shelf', [
        nameAttribute('create', 'name'),
        attribute('create', 'books', {
          ...relation('oneToMany', BOOK_UID, 'shelf'),
          ...shelfBooksOptions,
        }),
      ]),
    ],
    components: [],
  });
  expect(created.statusCode).toBe(200);

  await waitForSave();
};

/** Deletes the types and components of this file and boots a new instance. */
const resetTypes = () =>
  restart(() => {
    for (const folder of TYPE_FOLDERS) {
      fs.rmSync(path.join(ctx.app.dir, 'src', 'api', folder), { recursive: true, force: true });
    }
    fs.rmSync(path.join(ctx.app.dir, 'src', 'components', COMPONENT_CATEGORY), {
      recursive: true,
      force: true,
    });
  });

/** The save of the retarget of Book.shelf from Shelf to Bookcase, with only Book in it. */
const bookOnlyRetarget = (extraAttributes: Array<Record<string, unknown>> = []) =>
  contentType('update', 'rt-book', [
    nameAttribute('update', 'title'),
    attribute('update', 'shelf', relation('manyToOne', BOOKCASE_UID, 'books')),
    ...extraAttributes,
  ]);

const schemaFile = (folder: string) =>
  path.join(ctx.app.dir, 'src', 'api', folder, 'content-types', folder, 'schema.json');

const readSchemaFile = (folder: string): Schema =>
  JSON.parse(fs.readFileSync(schemaFile(folder), 'utf8'));

const writeSchemaFile = (folder: string, schema: Schema) =>
  fs.writeFileSync(schemaFile(folder), JSON.stringify(schema, null, 2));

/** Sends the GET response of the single-type route of `uid` back, after `change` edits it. */
const putFromGet = async (uid: UID.ContentType, change: (schema: Schema) => void) => {
  const url = `/content-type-builder/content-types/${uid}`;
  const { body } = await rq({ method: 'GET', url });
  change(body.data.schema);

  bootBeforeWrite = await bootId(ctx.server);
  return rq({ method: 'PUT', url, body: { contentType: body.data.schema } });
};

/** Sends the GET response of the single-type route back, after `change` edits its schema. */
const putBookFromGet = (change: (schema: Schema) => void) => putFromGet(BOOK_UID, change);

/**
 * Checks that `write`, a Content-Type Builder write, answers a 400 with `reason` and changes
 * nothing: the files of this file's types and components are the same, and the server that
 * answered still runs.
 */
const expectRefused = async (write: () => Promise<RqResponse>, reason: string) => {
  const folders = [
    ...TYPE_FOLDERS.map((folder) => path.join(ctx.app.dir, 'src', 'api', folder)),
    path.join(ctx.app.dir, 'src', 'components', COMPONENT_CATEGORY),
  ];
  const readFiles = () =>
    folders.flatMap((folder) =>
      fs.existsSync(folder)
        ? fs
            .readdirSync(folder, { recursive: true, encoding: 'utf8' })
            .sort()
            .map((file) => {
              const filePath = path.join(folder, file);
              return [
                filePath,
                fs.statSync(filePath).isFile() ? fs.readFileSync(filePath, 'utf8') : null,
              ];
            })
        : []
    );
  const filesBefore = readFiles();
  bootBeforeWrite = await bootId(ctx.server);

  const res = await write();

  expect(res.statusCode).toBe(400);
  expect(res.body.error).toContain(reason);
  expect(readFiles()).toEqual(filesBefore);
  expect(await bootId(ctx.server)).toBe(bootBeforeWrite);
};

/**
 * Checks the result of a retarget of Shelf.books from Book to Bookcase: the old owner Book.shelf
 * is deleted with its link table, Bookcase.shelf owns Shelf.books, and the relation works.
 */
const expectInverseSideRetargeted = async (oldLinkTable: string, shelfId: Data.DocumentID) => {
  expect(await attributesOf(BOOK_UID)).not.toHaveProperty('shelf');
  expect((await attributesOf(BOOKCASE_UID)).shelf).toMatchObject({
    type: 'relation',
    relation: 'manyToOne',
    target: SHELF_UID,
    inversedBy: 'books',
  });
  expect((await attributesOf(SHELF_UID)).books).toMatchObject({
    type: 'relation',
    relation: 'oneToMany',
    target: BOOKCASE_UID,
    mappedBy: 'shelf',
  });
  expect(await runInServer(ctx.server, SCRIPT, 'hasTable', { name: oldLinkTable })).toBe(false);

  const bookcase = await documents<Doc>(ctx.server, BOOKCASE_UID, 'create', {
    data: { name: 'Bookcase 1', shelf: shelfId },
  });
  const shelfWithBooks = await documents<Doc | null>(ctx.server, SHELF_UID, 'findOne', {
    documentId: shelfId,
    populate: ['books'],
  });
  expect(shelfWithBooks?.books).toMatchObject([{ documentId: bookcase.documentId }]);
};

/** Creates a shelf with one book, and returns the link table of Book.shelf. */
const seedLinkedBook = async () => {
  const shelf = await documents<Doc>(ctx.server, SHELF_UID, 'create', {
    data: { name: 'Shelf 1' },
  });
  await documents(ctx.server, BOOK_UID, 'create', {
    data: { title: 'Book 1', shelf: shelf.documentId },
  });

  const joinTable = await runInServer<{ name: string; count: number }>(
    ctx.server,
    SCRIPT,
    'linkTable',
    { uid: BOOK_UID, attribute: 'shelf' }
  );
  expect(joinTable.count).toBe(1);

  return { shelfId: shelf.documentId, oldLinkTable: joinTable.name };
};

/** Every order of `items`, as the order of the types in a save. */
const permutations = <T>(items: T[]): T[][] =>
  items.length <= 1
    ? [items]
    : items.flatMap((item, index) =>
        permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
          item,
          ...rest,
        ])
      );

describe('Content Type Builder - retarget a relation under its own name', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'ctb-relation-retarget',
      scaffold(app) {
        ignoreSchemaFileChanges(app);
        scaffoldServerScript(app, path.join(__dirname, 'server/relation-retarget.js'));
      },
      seed: {
        adminUsers: [SUPER_ADMIN],
        apiTokens: [{ name: 'full-access', type: 'full-access' }],
      },
    });
    rq = await createAdminRq(ctx.server);
    contentAPI = asRq(
      createContentAPIClient(ctx.server, { token: ctx.seeded.apiTokens[0].accessKey })
    );
  });

  afterEach(async () => {
    await resetTypes();
  });

  afterAll(stopAllServers);

  test('moves Book.shelf to Bookcase and keeps a valid pair after the restart', async () => {
    await createTypes();

    // A link that exists before the retarget
    const shelf = await documents<Doc>(ctx.server, SHELF_UID, 'create', {
      data: { name: 'Shelf 1' },
    });
    const linkedBook = await documents<Doc>(ctx.server, BOOK_UID, 'create', {
      data: { title: 'Linked book', shelf: shelf.documentId },
    });

    // The save the admin sends, with the types in the order that deleted Book.shelf
    const res = await updateSchema({
      contentTypes: [
        bookOnlyRetarget(),
        contentType('update', 'rt-bookcase', [
          nameAttribute('update', 'name'),
          attribute('create', 'books', relation('oneToMany', BOOK_UID, 'shelf')),
        ]),
        contentType('update', 'rt-shelf', [
          nameAttribute('update', 'name'),
          attribute('delete', 'books', relation('oneToMany', BOOK_UID, 'shelf')),
        ]),
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    // Boot runs the database check that every inverse side has an owner pointing back
    await waitForSave();

    expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({
      type: 'relation',
      relation: 'manyToOne',
      target: BOOKCASE_UID,
      inversedBy: 'books',
    });
    expect((await attributesOf(BOOKCASE_UID)).books).toMatchObject({
      type: 'relation',
      relation: 'oneToMany',
      target: BOOK_UID,
      mappedBy: 'shelf',
    });
    expect(await attributesOf(SHELF_UID)).not.toHaveProperty('books');

    // The link to the old target does not point to a bookcase
    const bookcase = await documents<Doc>(ctx.server, BOOKCASE_UID, 'create', {
      data: { name: 'Bookcase 1' },
    });
    const unlinked = await documents<Doc | null>(ctx.server, BOOK_UID, 'findOne', {
      documentId: linkedBook.documentId,
      populate: ['shelf'],
    });
    expect(unlinked?.shelf).toBeNull();

    // The relation stores and reads back from both sides, for a new and for the old book
    const newBook = await documents<Doc>(ctx.server, BOOK_UID, 'create', {
      data: { title: 'New book', shelf: bookcase.documentId },
    });
    await documents(ctx.server, BOOK_UID, 'update', {
      documentId: linkedBook.documentId,
      data: { shelf: bookcase.documentId },
    });

    const bookcaseWithBooks = await documents<Doc>(ctx.server, BOOKCASE_UID, 'findOne', {
      documentId: bookcase.documentId,
      populate: ['books'],
    });
    const newBookWithShelf = await documents<Doc | null>(ctx.server, BOOK_UID, 'findOne', {
      documentId: newBook.documentId,
      populate: ['shelf'],
    });

    expect(
      (bookcaseWithBooks.books as Array<{ documentId: Data.DocumentID }>)
        .map((book) => book.documentId)
        .sort()
    ).toEqual([linkedBook.documentId, newBook.documentId].sort());
    expect(newBookWithShelf?.shelf).toMatchObject({ documentId: bookcase.documentId });
  });

  // A body in the stored format names the other side with inversedBy or mappedBy, without
  // targetAttribute: direct clients and the api-tests modifyContentType helper send it
  test.each(['oneToOne', 'manyToMany'])(
    'changes Book.shelf to %s through the single-type route with a body in the stored format',
    async (kind) => {
      await createTypes();

      const res = await putFromGet(BOOK_UID, (schema) => {
        expect(schema.attributes.shelf).toMatchObject({ inversedBy: 'books' });
        delete schema.attributes.shelf.targetAttribute;
        schema.attributes.shelf.relation = kind;
      });
      expect(res.statusCode).toBe(201);

      await waitForSave();

      expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({
        relation: kind,
        target: SHELF_UID,
        inversedBy: 'books',
      });
      expect((await attributesOf(SHELF_UID)).books).toMatchObject({
        relation: kind,
        target: BOOK_UID,
        mappedBy: 'shelf',
      });

      const shelf = await documents<Doc>(ctx.server, SHELF_UID, 'create', {
        data: { name: 'Shelf 1' },
      });
      const book = await documents<Doc>(ctx.server, BOOK_UID, 'create', {
        data: {
          title: 'Book 1',
          shelf: kind === 'oneToOne' ? shelf.documentId : [shelf.documentId],
        },
      });
      const shelfWithBooks = await documents<Doc | null>(ctx.server, SHELF_UID, 'findOne', {
        documentId: shelf.documentId,
        populate: ['books'],
      });
      const books = shelfWithBooks?.books;
      expect(Array.isArray(books) ? books : [books]).toMatchObject([
        { documentId: book.documentId },
      ]);
    }
  );

  test('changes the kind of Book.shelf in a save with only Book', async () => {
    await createTypes();

    const res = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-book', [
          nameAttribute('update', 'title'),
          attribute('update', 'shelf', relation('manyToMany', SHELF_UID, 'books')),
        ]),
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await waitForSave();

    expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({
      relation: 'manyToMany',
      inversedBy: 'books',
    });
    expect((await attributesOf(SHELF_UID)).books).toMatchObject({
      relation: 'manyToMany',
      mappedBy: 'shelf',
    });
  });

  test('keeps the owner of a hidden inverse side when Shelf is saved with a body in the stored format', async () => {
    await createTypes();

    // Shelf.books is not visible: the GET response of the route does not have it
    const shelfSchema = readSchemaFile('rt-shelf');
    shelfSchema.attributes.books.visible = false;
    await restart(() => writeSchemaFile('rt-shelf', shelfSchema));

    const res = await putFromGet(SHELF_UID, (schema) => {
      expect(schema.attributes).not.toHaveProperty('books');
      // A client that sends the stored schema also sends Shelf.books, in the stored format
      schema.attributes.books = shelfSchema.attributes.books;
      schema.attributes.label = { type: 'string' };
    });
    expect(res.statusCode).toBe(201);

    await waitForSave();

    expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({
      target: SHELF_UID,
      inversedBy: 'books',
    });
    expect((await attributesOf(SHELF_UID)).books).toMatchObject({
      target: BOOK_UID,
      mappedBy: 'shelf',
      visible: false,
    });
  });

  // Retargeting an inverse side deletes its old owner and the link rows of that owner
  test('retargets the inverse side as the admin form sends it, and deletes the old owner', async () => {
    await createTypes();
    const { shelfId, oldLinkTable } = await seedLinkedBook();

    // The admin form deletes the old owner, creates the new owner and retargets Shelf.books
    const res = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-book', [
          nameAttribute('update', 'title'),
          attribute('delete', 'shelf', relation('manyToOne', SHELF_UID, 'books')),
        ]),
        contentType('update', 'rt-bookcase', [
          nameAttribute('update', 'name'),
          attribute('create', 'shelf', relation('manyToOne', SHELF_UID, 'books')),
        ]),
        contentType('update', 'rt-shelf', [
          nameAttribute('update', 'name'),
          attribute('update', 'books', relation('oneToMany', BOOKCASE_UID, 'shelf')),
        ]),
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await waitForSave();

    await expectInverseSideRetargeted(oldLinkTable, shelfId);
  });

  test('retargets the inverse side in a save with only Shelf, and deletes the old owner', async () => {
    await createTypes();
    const { shelfId, oldLinkTable } = await seedLinkedBook();

    const res = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-shelf', [
          nameAttribute('update', 'name'),
          attribute('update', 'books', relation('oneToMany', BOOKCASE_UID, 'shelf')),
        ]),
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await waitForSave();

    await expectInverseSideRetargeted(oldLinkTable, shelfId);
  });

  test('keeps a one-way relation of the old target when the save has only Book', async () => {
    await createTypes();

    // Shelf.books is a one-way relation to Book: not the other side of Book.shelf
    const shelfSchema = readSchemaFile('rt-shelf');
    shelfSchema.attributes.books = { type: 'relation', relation: 'oneToMany', target: BOOK_UID };
    await restart(() => writeSchemaFile('rt-shelf', shelfSchema));

    const book = await documents<Doc>(ctx.server, BOOK_UID, 'create', {
      data: { title: 'Book 1' },
    });
    const shelf = await documents<Doc>(ctx.server, SHELF_UID, 'create', {
      data: { name: 'Shelf 1', books: [book.documentId] },
    });

    const res = await updateSchema({ contentTypes: [bookOnlyRetarget()], components: [] });
    expect(res.statusCode).toBe(200);

    await waitForSave();

    expect((await attributesOf(SHELF_UID)).books).toEqual({
      type: 'relation',
      relation: 'oneToMany',
      target: BOOK_UID,
    });

    const shelfWithBooks = await documents<Doc | null>(ctx.server, SHELF_UID, 'findOne', {
      documentId: shelf.documentId,
      populate: ['books'],
    });
    expect(shelfWithBooks?.books).toMatchObject([{ documentId: book.documentId }]);
  });

  test('keeps the options of a counterpart that another attribute takes over', async () => {
    await createTypes({ private: true });

    // Book.mainShelf takes over Shelf.books, which is private, in a save with only Book
    const res = await updateSchema({
      contentTypes: [
        bookOnlyRetarget([
          attribute('create', 'mainShelf', relation('manyToOne', SHELF_UID, 'books')),
        ]),
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await waitForSave();

    expect((await attributesOf(SHELF_UID)).books).toMatchObject({
      type: 'relation',
      relation: 'oneToMany',
      target: BOOK_UID,
      mappedBy: 'mainShelf',
      private: true,
    });
    expect((await attributesOf(BOOKCASE_UID)).books).toMatchObject({ mappedBy: 'shelf' });

    const shelf = await documents<Doc>(ctx.server, SHELF_UID, 'create', {
      data: { name: 'Shelf 1' },
    });
    await documents(ctx.server, BOOK_UID, 'create', {
      data: { title: 'Book 1', mainShelf: shelf.documentId },
    });

    const shelves = await contentAPI({ method: 'GET', url: '/rt-shelfs?populate=*' });
    expect(shelves.statusCode).toBe(200);
    expect(shelves.body.data).toHaveLength(1);
    expect(shelves.body.data[0]).not.toHaveProperty('books');
  });
  test('renames the counterpart through the single-type route', async () => {
    await createTypes();

    // The GET response has the stored inversedBy next to targetAttribute
    const res = await putBookFromGet((schema) => {
      expect(schema.attributes.shelf).toMatchObject({
        targetAttribute: 'books',
        inversedBy: 'books',
      });
      schema.attributes.shelf.targetAttribute = 'tomes';
    });
    expect(res.statusCode).toBe(201);

    await waitForSave();

    expect(await attributesOf(SHELF_UID)).not.toHaveProperty('books');
    expect((await attributesOf(SHELF_UID)).tomes).toMatchObject({ mappedBy: 'shelf' });
    expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({ inversedBy: 'tomes' });
  });

  test('changes the owner to a oneToMany through the single-type route', async () => {
    await createTypes();

    // The GET response has the stored inversedBy next to targetAttribute
    const res = await putBookFromGet((schema) => {
      schema.attributes.shelf.relation = 'oneToMany';
    });
    expect(res.statusCode).toBe(201);

    await waitForSave();

    expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({
      relation: 'oneToMany',
      target: SHELF_UID,
      mappedBy: 'books',
    });
    expect((await attributesOf(BOOK_UID)).shelf).not.toHaveProperty('inversedBy');
    expect((await attributesOf(SHELF_UID)).books).toMatchObject({
      relation: 'manyToOne',
      target: BOOK_UID,
      inversedBy: 'shelf',
    });
  });

  test('makes the owner a one-way relation through the single-type route', async () => {
    await createTypes();

    // The GET response has the stored inversedBy next to targetAttribute
    const res = await putBookFromGet((schema) => {
      expect(schema.attributes.shelf).toMatchObject({ inversedBy: 'books' });
      schema.attributes.shelf.targetAttribute = null;
    });
    expect(res.statusCode).toBe(201);

    await waitForSave();

    expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({
      relation: 'manyToOne',
      target: SHELF_UID,
    });
    expect((await attributesOf(BOOK_UID)).shelf).not.toHaveProperty('inversedBy');
    expect(await attributesOf(SHELF_UID)).not.toHaveProperty('books');
  });

  test('rejects a save of Shelf alone that moves one side of a self relation and keeps the other side', async () => {
    await createTypes();

    // Shelf.parent owns Shelf.children
    const selfPair = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-shelf', [
          nameAttribute('update', 'name'),
          attribute('update', 'books', relation('oneToMany', BOOK_UID, 'shelf')),
          attribute('create', 'parent', relation('manyToOne', SHELF_UID, 'children')),
          attribute('create', 'children', relation('oneToMany', SHELF_UID, 'parent')),
        ]),
      ],
      components: [],
    });
    expect(selfPair.statusCode).toBe(200);
    await waitForSave();
    const shelfFile = readSchemaFile('rt-shelf');

    // parent moves to Book, and children stays as it was
    const res = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-shelf', [
          nameAttribute('update', 'name'),
          attribute('update', 'books', relation('oneToMany', BOOK_UID, 'shelf')),
          attribute('update', 'parent', relation('manyToOne', BOOK_UID, 'children')),
          attribute('update', 'children', relation('oneToMany', SHELF_UID, 'parent')),
        ]),
      ],
      components: [],
    });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('parent is not a relation that points back to children');
    expect(readSchemaFile('rt-shelf')).toEqual(shelfFile);

    await restart();

    expect((await attributesOf(SHELF_UID)).parent).toMatchObject({
      target: SHELF_UID,
      inversedBy: 'children',
    });
    expect((await attributesOf(SHELF_UID)).children).toMatchObject({
      target: SHELF_UID,
      mappedBy: 'parent',
    });
  });

  test('retargets through the single-type route next to a non-configurable owner of the same inverse side', async () => {
    await createTypes();

    // Book.mainShelf, not configurable, is the owner of Shelf.books
    const bookSchema = readSchemaFile('rt-book');
    bookSchema.attributes.mainShelf = {
      type: 'relation',
      relation: 'manyToOne',
      target: SHELF_UID,
      inversedBy: 'books',
      configurable: false,
    };
    const shelfSchema = readSchemaFile('rt-shelf');
    shelfSchema.attributes.books.mappedBy = 'mainShelf';
    await restart(() => {
      writeSchemaFile('rt-book', bookSchema);
      writeSchemaFile('rt-shelf', shelfSchema);
    });

    const res = await putBookFromGet((schema) => {
      schema.attributes.shelf.target = BOOKCASE_UID;
    });
    expect(res.statusCode).toBe(201);

    await waitForSave();

    expect((await attributesOf(SHELF_UID)).books).toMatchObject({ mappedBy: 'mainShelf' });
    expect((await attributesOf(BOOK_UID)).mainShelf).toMatchObject({
      target: SHELF_UID,
      inversedBy: 'books',
    });
    expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({
      target: BOOKCASE_UID,
      inversedBy: 'books',
    });
    expect((await attributesOf(BOOKCASE_UID)).books).toMatchObject({ mappedBy: 'shelf' });
  });
  test('retargets in a save with only Book, and removes the inverse side on the old target', async () => {
    await createTypes();

    const res = await updateSchema({ contentTypes: [bookOnlyRetarget()], components: [] });
    expect(res.statusCode).toBe(200);

    await waitForSave();

    expect(await attributesOf(SHELF_UID)).not.toHaveProperty('books');
    expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({
      target: BOOKCASE_UID,
      inversedBy: 'books',
    });
    expect((await attributesOf(BOOKCASE_UID)).books).toMatchObject({ mappedBy: 'shelf' });
  });

  test('retargets with Bookcase before Book and no Shelf in the save', async () => {
    await createTypes();

    const res = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-bookcase', [
          nameAttribute('update', 'name'),
          attribute('create', 'books', relation('oneToMany', BOOK_UID, 'shelf')),
        ]),
        bookOnlyRetarget(),
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await waitForSave();

    expect(await attributesOf(SHELF_UID)).not.toHaveProperty('books');
    expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({
      target: BOOKCASE_UID,
      inversedBy: 'books',
    });
    expect((await attributesOf(BOOKCASE_UID)).books).toMatchObject({ mappedBy: 'shelf' });
  });

  test('keeps a one-way relation that an owner names when a save of Book does not change it', async () => {
    await createTypes();

    // Book.shelf names Shelf.books, which is a one-way relation to Book
    const shelfSchema = readSchemaFile('rt-shelf');
    shelfSchema.attributes.books = { type: 'relation', relation: 'oneToMany', target: BOOK_UID };
    await restart(() => writeSchemaFile('rt-shelf', shelfSchema));

    const book = await documents<Doc>(ctx.server, BOOK_UID, 'create', {
      data: { title: 'Book 1' },
    });
    const shelf = await documents<Doc>(ctx.server, SHELF_UID, 'create', {
      data: { name: 'Shelf 1', books: [book.documentId] },
    });

    // Book gets a new text field, and shelf is sent as the schema route returns it
    const res = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-book', [
          nameAttribute('update', 'title'),
          attribute('update', 'shelf', relation('manyToOne', SHELF_UID, 'books')),
          nameAttribute('create', 'subtitle'),
        ]),
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await waitForSave();

    expect((await attributesOf(SHELF_UID)).books).toEqual({
      type: 'relation',
      relation: 'oneToMany',
      target: BOOK_UID,
    });
    const shelfWithBooks = await documents<Doc | null>(ctx.server, SHELF_UID, 'findOne', {
      documentId: shelf.documentId,
      populate: ['books'],
    });
    expect(shelfWithBooks?.books).toMatchObject([{ documentId: book.documentId }]);
  });

  test('rejects a new relation whose counterpart name is a scalar attribute of the target', async () => {
    await createTypes();
    const bookcase = await documents<Doc>(ctx.server, BOOKCASE_UID, 'create', {
      data: { name: 'Bookcase 1' },
    });

    const res = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-book', [
          nameAttribute('update', 'title'),
          attribute('update', 'shelf', relation('manyToOne', SHELF_UID, 'books')),
          attribute('create', 'bookcase', relation('manyToOne', BOOKCASE_UID, 'name')),
        ]),
      ],
      components: [],
    });
    expect(res.statusCode).toBe(400);

    await restart();

    expect(await attributesOf(BOOK_UID)).not.toHaveProperty('bookcase');
    expect((await attributesOf(BOOKCASE_UID)).name).toEqual({ type: 'string' });
    const stored = await documents<Doc | null>(ctx.server, BOOKCASE_UID, 'findOne', {
      documentId: bookcase.documentId,
    });
    expect(stored?.name).toBe('Bookcase 1');
  });

  test('rejects a new relation whose counterpart name is a one-way relation of the target', async () => {
    await createTypes();

    // Bookcase.items is a one-way relation to Book with one link
    const created = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-bookcase', [
          nameAttribute('update', 'name'),
          attribute('create', 'items', relation('oneToMany', BOOK_UID)),
        ]),
      ],
      components: [],
    });
    expect(created.statusCode).toBe(200);
    await waitForSave();

    const book = await documents<Doc>(ctx.server, BOOK_UID, 'create', {
      data: { title: 'Book 1' },
    });
    const bookcase = await documents<Doc>(ctx.server, BOOKCASE_UID, 'create', {
      data: { name: 'Bookcase 1', items: [book.documentId] },
    });

    const res = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-book', [
          nameAttribute('update', 'title'),
          attribute('update', 'shelf', relation('manyToOne', SHELF_UID, 'books')),
          attribute('create', 'bookcase', relation('manyToOne', BOOKCASE_UID, 'items')),
        ]),
      ],
      components: [],
    });
    expect(res.statusCode).toBe(400);

    await restart();

    expect((await attributesOf(BOOKCASE_UID)).items).toEqual({
      type: 'relation',
      relation: 'oneToMany',
      target: BOOK_UID,
    });
    const bookcaseWithItems = await documents<Doc | null>(ctx.server, BOOKCASE_UID, 'findOne', {
      documentId: bookcase.documentId,
      populate: ['items'],
    });
    expect(bookcaseWithItems?.items).toMatchObject([{ documentId: book.documentId }]);
  });
  test('keeps the options of the counterpart when a save of Book renames it', async () => {
    await createTypes({ private: true, required: true });

    const res = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-book', [
          nameAttribute('update', 'title'),
          attribute('update', 'shelf', relation('manyToOne', SHELF_UID, 'tomes')),
        ]),
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await waitForSave();

    expect(await attributesOf(SHELF_UID)).not.toHaveProperty('books');
    expect((await attributesOf(SHELF_UID)).tomes).toMatchObject({
      type: 'relation',
      relation: 'oneToMany',
      target: BOOK_UID,
      mappedBy: 'shelf',
      private: true,
      required: true,
    });
    expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({ inversedBy: 'tomes' });
  });
  test.each(permutations(['rt-book', 'rt-bookcase', 'rt-shelf']))(
    'retargets Book.shelf as the admin form sends it, with the types in the order %s, %s, %s',
    async (...order) => {
      await createTypes();

      const payloads: Record<string, Record<string, unknown>> = {
        'rt-book': bookOnlyRetarget(),
        'rt-bookcase': contentType('update', 'rt-bookcase', [
          nameAttribute('update', 'name'),
          attribute('create', 'books', relation('oneToMany', BOOK_UID, 'shelf')),
        ]),
        'rt-shelf': contentType('update', 'rt-shelf', [
          nameAttribute('update', 'name'),
          attribute('delete', 'books', relation('oneToMany', BOOK_UID, 'shelf')),
        ]),
      };

      const res = await updateSchema({
        contentTypes: order.map((type) => payloads[type]),
        components: [],
      });
      expect(res.statusCode).toBe(200);

      await waitForSave();

      expect(await attributesOf(SHELF_UID)).not.toHaveProperty('books');
      expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({
        target: BOOKCASE_UID,
        inversedBy: 'books',
      });
      expect((await attributesOf(BOOKCASE_UID)).books).toMatchObject({
        target: BOOK_UID,
        mappedBy: 'shelf',
      });
    }
  );

  test.each(permutations(['rt-book', 'rt-shelf']))(
    'makes a one-way Book.shelf two-way as the admin form sends it, with the types in the order %s, %s',
    async (...order) => {
      await createTypes();

      // Book.shelf is a one-way relation to Shelf
      const bookSchema = readSchemaFile('rt-book');
      delete bookSchema.attributes.shelf.inversedBy;
      const shelfSchema = readSchemaFile('rt-shelf');
      delete shelfSchema.attributes.books;
      await restart(() => {
        writeSchemaFile('rt-book', bookSchema);
        writeSchemaFile('rt-shelf', shelfSchema);
      });

      const payloads: Record<string, Record<string, unknown>> = {
        'rt-book': contentType('update', 'rt-book', [
          nameAttribute('update', 'title'),
          attribute('update', 'shelf', relation('manyToOne', SHELF_UID, 'books')),
        ]),
        'rt-shelf': contentType('update', 'rt-shelf', [
          nameAttribute('update', 'name'),
          attribute('create', 'books', relation('oneToMany', BOOK_UID, 'shelf')),
        ]),
      };

      const res = await updateSchema({
        contentTypes: order.map((type) => payloads[type]),
        components: [],
      });
      expect(res.statusCode).toBe(200);

      await waitForSave();

      expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({ inversedBy: 'books' });
      expect((await attributesOf(SHELF_UID)).books).toMatchObject({ mappedBy: 'shelf' });
    }
  );

  test.each(permutations(['rt-book', 'rt-bookcase']))(
    'gives a new relation a counterpart name that Bookcase frees in the same save, with the types in the order %s, %s',
    async (...order) => {
      await createTypes();

      const payloads: Record<string, Record<string, unknown>> = {
        'rt-book': contentType('update', 'rt-book', [
          nameAttribute('update', 'title'),
          attribute('update', 'shelf', relation('manyToOne', SHELF_UID, 'books')),
          attribute('create', 'bookcase', relation('manyToOne', BOOKCASE_UID, 'name')),
        ]),
        'rt-bookcase': {
          ...contentType('update', 'rt-bookcase', [
            nameAttribute('update', 'label'),
            attribute('create', 'name', relation('oneToMany', BOOK_UID, 'bookcase')),
          ]),
          renames: [{ oldName: 'name', newName: 'label' }],
        },
      };

      const res = await updateSchema({
        contentTypes: order.map((type) => payloads[type]),
        components: [],
      });
      expect(res.statusCode).toBe(200);

      await waitForSave();

      expect((await attributesOf(BOOKCASE_UID)).label).toMatchObject({ type: 'string' });
      expect((await attributesOf(BOOK_UID)).bookcase).toMatchObject({ inversedBy: 'name' });
      expect((await attributesOf(BOOKCASE_UID)).name).toMatchObject({ mappedBy: 'bookcase' });
    }
  );

  test('renames a string of Book and gives its name to the other side of a self relation', async () => {
    await createTypes();

    const added = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-book', [
          nameAttribute('update', 'title'),
          attribute('update', 'shelf', relation('manyToOne', SHELF_UID, 'books')),
          nameAttribute('create', 'children'),
        ]),
      ],
      components: [],
    });
    expect(added.statusCode).toBe(200);
    await waitForSave();

    const res = await updateSchema({
      contentTypes: [
        {
          ...contentType('update', 'rt-book', [
            nameAttribute('update', 'title'),
            attribute('update', 'shelf', relation('manyToOne', SHELF_UID, 'books')),
            nameAttribute('update', 'kids'),
            attribute('create', 'parent', relation('manyToOne', BOOK_UID, 'children')),
            attribute('create', 'children', relation('oneToMany', BOOK_UID, 'parent')),
          ]),
          renames: [{ oldName: 'children', newName: 'kids' }],
        },
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await waitForSave();

    expect((await attributesOf(BOOK_UID)).kids).toMatchObject({ type: 'string' });
    expect((await attributesOf(BOOK_UID)).parent).toMatchObject({ inversedBy: 'children' });
    expect((await attributesOf(BOOK_UID)).children).toMatchObject({ mappedBy: 'parent' });
  });

  describe('a relation sent in the stored format (inversedBy or mappedBy, no targetAttribute)', () => {
    const putShelfFromGet = (change: (schema: Schema) => void) => putFromGet(SHELF_UID, change);

    test('rejects an owner whose other side the save removes', async () => {
      await createTypes();

      // Book drops shelf and adds rack, with the other side of shelf
      await expectRefused(
        () =>
          putBookFromGet((schema) => {
            delete schema.attributes.shelf;
            schema.attributes.rack = {
              type: 'relation',
              relation: 'manyToOne',
              target: SHELF_UID,
              inversedBy: 'books',
            };
          }),
        `Relation rack of ${BOOK_UID} cannot have books of ${SHELF_UID} as its other side: ${SHELF_UID} has no attribute books after the save`
      );
    });

    test('rejects an inverse side whose other side the save removes', async () => {
      await createTypes();

      // Shelf drops books and adds volumes, with the other side of books
      await expectRefused(
        () =>
          putShelfFromGet((schema) => {
            delete schema.attributes.books;
            schema.attributes.volumes = {
              type: 'relation',
              relation: 'oneToMany',
              target: BOOK_UID,
              mappedBy: 'shelf',
            };
          }),
        `Relation volumes of ${SHELF_UID} cannot have shelf of ${BOOK_UID} as its other side: ${BOOK_UID} has no attribute shelf after the save`
      );
    });

    test.each([
      [
        'an owner whose other side points back to another attribute',
        BOOK_UID,
        'rack',
        { type: 'relation', relation: 'manyToOne', target: SHELF_UID, inversedBy: 'books' },
        `books is not a oneToMany relation to ${BOOK_UID} with mappedBy rack`,
      ],
      [
        'an inverse side whose other side points back to another attribute',
        SHELF_UID,
        'volumes',
        { type: 'relation', relation: 'oneToMany', target: BOOK_UID, mappedBy: 'shelf' },
        `shelf is not a manyToOne relation to ${SHELF_UID} with inversedBy volumes`,
      ],
      [
        'a oneToMany owner',
        BOOK_UID,
        'racks',
        { type: 'relation', relation: 'oneToMany', target: SHELF_UID, inversedBy: 'books' },
        'a oneToMany relation cannot have inversedBy',
      ],
    ])('rejects %s', async (_label, uid, key, attribute, reason) => {
      await createTypes();

      await expectRefused(
        () =>
          putFromGet(uid, (schema) => {
            schema.attributes[key] = attribute;
          }),
        reason
      );
    });

    test('rejects a self relation whose sides do not have matching kinds', async () => {
      await createTypes();

      await expectRefused(
        () =>
          putBookFromGet((schema) => {
            schema.attributes.parent = {
              type: 'relation',
              relation: 'manyToOne',
              target: BOOK_UID,
              inversedBy: 'children',
            };
            schema.attributes.children = {
              type: 'relation',
              relation: 'manyToMany',
              target: BOOK_UID,
              mappedBy: 'parent',
            };
          }),
        `children is not a oneToMany relation to ${BOOK_UID} with mappedBy parent`
      );
    });

    test('rejects a new type whose relation names an attribute that its target does not have', async () => {
      await createTypes();

      await expectRefused(
        () =>
          rq({
            method: 'POST',
            url: '/content-type-builder/content-types',
            body: {
              contentType: {
                displayName: 'rt-magazine',
                singularName: 'rt-magazine',
                pluralName: 'rt-magazines',
                kind: 'collectionType',
                draftAndPublish: false,
                attributes: {
                  shelf: {
                    type: 'relation',
                    relation: 'manyToOne',
                    target: SHELF_UID,
                    inversedBy: 'magazines',
                  },
                },
              },
            },
          }),
        `${SHELF_UID} has no attribute magazines after the save`
      );
    });

    test('rejects a component relation that names an attribute of its target', async () => {
      await createTypes();

      await expectRefused(
        () =>
          rq({
            method: 'POST',
            url: '/content-type-builder/components',
            body: {
              component: {
                category: COMPONENT_CATEGORY,
                displayName: 'rack',
                attributes: {
                  shelf: {
                    type: 'relation',
                    relation: 'oneToOne',
                    target: SHELF_UID,
                    inversedBy: 'racks',
                  },
                },
              },
            },
          }),
        `${SHELF_UID} has no attribute racks after the save`
      );
    });

    test('accepts the GET response of both sides of a pair sent back unchanged', async () => {
      await createTypes();

      const book = await putBookFromGet(() => {});
      expect(book.statusCode).toBe(201);
      await waitForSave();

      const shelf = await putShelfFromGet(() => {});
      expect(shelf.statusCode).toBe(201);
      await waitForSave();

      expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({
        relation: 'manyToOne',
        target: SHELF_UID,
        inversedBy: 'books',
      });
      expect((await attributesOf(SHELF_UID)).books).toMatchObject({
        relation: 'oneToMany',
        target: BOOK_UID,
        mappedBy: 'shelf',
      });
    });

    test('accepts a new self relation whose two sides point back to each other', async () => {
      await createTypes();

      const res = await putBookFromGet((schema) => {
        schema.attributes.parent = {
          type: 'relation',
          relation: 'manyToOne',
          target: BOOK_UID,
          inversedBy: 'children',
        };
        schema.attributes.children = {
          type: 'relation',
          relation: 'oneToMany',
          target: BOOK_UID,
          mappedBy: 'parent',
        };
      });
      expect(res.statusCode).toBe(201);

      await waitForSave();

      const parent = await documents<Doc>(ctx.server, BOOK_UID, 'create', {
        data: { title: 'Parent' },
      });
      const child = await documents<Doc>(ctx.server, BOOK_UID, 'create', {
        data: { title: 'Child', parent: parent.documentId },
      });
      const parentWithChildren = await documents<Doc | null>(ctx.server, BOOK_UID, 'findOne', {
        documentId: parent.documentId,
        populate: ['children'],
      });
      expect(parentWithChildren?.children).toMatchObject([{ documentId: child.documentId }]);
    });
  });

  test('rejects a relation whose other side in the stored format is a scalar attribute', async () => {
    await createTypes();
    const shelf = await documents<Doc>(ctx.server, SHELF_UID, 'create', {
      data: { name: 'Shelf 1' },
    });

    const res = await putFromGet(BOOK_UID, (schema) => {
      delete schema.attributes.shelf.targetAttribute;
      schema.attributes.shelf.inversedBy = 'name';
    });
    expect(res.statusCode).toBe(400);

    await restart();

    expect((await attributesOf(SHELF_UID)).name).toMatchObject({ type: 'string' });
    expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({ inversedBy: 'books' });
    const stored = await documents<Doc | null>(ctx.server, SHELF_UID, 'findOne', {
      documentId: shelf.documentId,
    });
    expect(stored?.name).toBe('Shelf 1');
  });

  test('rejects a new type whose relation names a scalar attribute of an existing type', async () => {
    await createTypes();

    const res = await updateSchema({
      contentTypes: [
        contentType('create', 'rt-magazine', [
          nameAttribute('create', 'title'),
          attribute('create', 'bookcase', relation('manyToOne', BOOKCASE_UID, 'name')),
        ]),
      ],
      components: [],
    });
    expect(res.statusCode).toBe(400);

    await restart();

    expect(await loadedContentType(MAGAZINE_UID)).toBeUndefined();
    expect((await attributesOf(BOOKCASE_UID)).name).toMatchObject({ type: 'string' });
  });
  test('renames the owner of a self relation with the rename:field command', async () => {
    await createTypes();

    const added = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-book', [
          nameAttribute('update', 'title'),
          attribute('update', 'shelf', relation('manyToOne', SHELF_UID, 'books')),
          attribute('create', 'parent', relation('manyToOne', BOOK_UID, 'children')),
          attribute('create', 'children', relation('oneToMany', BOOK_UID, 'parent')),
        ]),
      ],
      components: [],
    });
    expect(added.statusCode).toBe(200);
    await waitForSave();

    const parent = await documents<Doc>(ctx.server, BOOK_UID, 'create', {
      data: { title: 'Parent' },
    });
    const child = await documents<Doc>(ctx.server, BOOK_UID, 'create', {
      data: { title: 'Child', parent: parent.documentId },
    });

    // The service of `strapi rename:field`
    await runInServer(ctx.server, SCRIPT, 'renameAttribute', {
      uid: BOOK_UID,
      oldName: 'parent',
      newName: 'mother',
    });

    await restart();

    expect(await attributesOf(BOOK_UID)).not.toHaveProperty('parent');
    expect((await attributesOf(BOOK_UID)).mother).toMatchObject({ inversedBy: 'children' });
    expect((await attributesOf(BOOK_UID)).children).toMatchObject({ mappedBy: 'mother' });

    const childWithMother = await documents<Doc | null>(ctx.server, BOOK_UID, 'findOne', {
      documentId: child.documentId,
      populate: ['mother'],
    });
    expect(childWithMother?.mother).toMatchObject({ documentId: parent.documentId });
  });

  test('deletes Shelf in a save that also sends Book with its relation to Shelf', async () => {
    await createTypes();

    // Book first in the save: its relation to Shelf is removed with Shelf
    const res = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-book', [
          nameAttribute('update', 'title'),
          attribute('update', 'shelf', relation('manyToOne', SHELF_UID, 'books')),
        ]),
        { action: 'delete', uid: SHELF_UID },
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await waitForSave();

    expect(await loadedContentType(SHELF_UID)).toBeUndefined();
    expect(await attributesOf(BOOK_UID)).not.toHaveProperty('shelf');
  });

  test('rejects a rename of an inverse side whose mappedBy names another attribute, when the save keeps its owner', async () => {
    await createTypes();

    // Shelf.books names oldShelf, which Book does not have: the database pairs it with
    // Book.shelf (inversedBy books), and the app boots
    const shelfSchema = readSchemaFile('rt-shelf');
    shelfSchema.attributes.books.mappedBy = 'oldShelf';
    await restart(() => writeSchemaFile('rt-shelf', shelfSchema));

    // Rename of Shelf.books to tomes, as the admin form sends it from that state
    const res = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-book', [
          nameAttribute('update', 'title'),
          attribute('update', 'shelf', relation('manyToOne', SHELF_UID, 'books')),
          attribute('create', 'oldShelf', relation('manyToOne', SHELF_UID, 'tomes')),
        ]),
        {
          ...contentType('update', 'rt-shelf', [
            nameAttribute('update', 'name'),
            attribute('update', 'tomes', relation('oneToMany', BOOK_UID, 'oldShelf')),
          ]),
          renames: [{ oldName: 'books', newName: 'tomes' }],
        },
      ],
      components: [],
    });
    expect(res.statusCode).toBe(400);

    await restart();

    expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({ inversedBy: 'books' });
    expect((await attributesOf(SHELF_UID)).books).toMatchObject({ mappedBy: 'oldShelf' });
  });
  test.each([
    ['the deletion first', true],
    ['Bookcase first', false],
  ])(
    'deletes Book and gives the other side name it frees to a new relation, with %s',
    async (_label, deleteFirst) => {
      await createTypes();

      const deletion = { action: 'delete', uid: BOOK_UID };
      const bookcase = contentType('update', 'rt-bookcase', [
        nameAttribute('update', 'name'),
        attribute('create', 'rack', relation('manyToOne', SHELF_UID, 'books')),
      ]);

      const res = await updateSchema({
        contentTypes: deleteFirst ? [deletion, bookcase] : [bookcase, deletion],
        components: [],
      });
      expect(res.statusCode).toBe(200);

      await waitForSave();

      expect(await loadedContentType(BOOK_UID)).toBeUndefined();
      expect((await attributesOf(BOOKCASE_UID)).rack).toMatchObject({ inversedBy: 'books' });
      expect((await attributesOf(SHELF_UID)).books).toMatchObject({
        target: BOOKCASE_UID,
        mappedBy: 'rack',
      });
    }
  );
  test('makes a one-way manyToMany two-way with Shelf first and keeps its links', async () => {
    await createTypes();

    // Book.shelf is a one-way manyToMany to Shelf, with one link
    const bookSchema = readSchemaFile('rt-book');
    bookSchema.attributes.shelf = { type: 'relation', relation: 'manyToMany', target: SHELF_UID };
    const shelfSchema = readSchemaFile('rt-shelf');
    delete shelfSchema.attributes.books;
    await restart(() => {
      writeSchemaFile('rt-book', bookSchema);
      writeSchemaFile('rt-shelf', shelfSchema);
    });

    const shelf = await documents<Doc>(ctx.server, SHELF_UID, 'create', {
      data: { name: 'Shelf 1' },
    });
    const book = await documents<Doc>(ctx.server, BOOK_UID, 'create', {
      data: { title: 'Book 1', shelf: [shelf.documentId] },
    });

    // The admin form sends both types; Shelf comes first
    const res = await updateSchema({
      contentTypes: [
        contentType('update', 'rt-shelf', [
          nameAttribute('update', 'name'),
          attribute('create', 'books', relation('manyToMany', BOOK_UID, 'shelf')),
        ]),
        contentType('update', 'rt-book', [
          nameAttribute('update', 'title'),
          attribute('update', 'shelf', relation('manyToMany', SHELF_UID, 'books')),
        ]),
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await waitForSave();

    // Book.shelf, which held the links, stays the owner
    expect((await attributesOf(BOOK_UID)).shelf).toMatchObject({ inversedBy: 'books' });
    expect((await attributesOf(SHELF_UID)).books).toMatchObject({ mappedBy: 'shelf' });

    const bookWithShelf = await documents<Doc | null>(ctx.server, BOOK_UID, 'findOne', {
      documentId: book.documentId,
      populate: ['shelf'],
    });
    const shelfWithBooks = await documents<Doc | null>(ctx.server, SHELF_UID, 'findOne', {
      documentId: shelf.documentId,
      populate: ['books'],
    });
    expect(bookWithShelf?.shelf).toMatchObject([{ documentId: shelf.documentId }]);
    expect(shelfWithBooks?.books).toMatchObject([{ documentId: book.documentId }]);
  });
  test('gives a new relation the name of a one-way relation to a deleted type, and owns the pair', async () => {
    await createTypes();

    // Shelf.alias is a one-way manyToMany to Bookcase, with one link
    const shelfSchema = readSchemaFile('rt-shelf');
    shelfSchema.attributes.alias = {
      type: 'relation',
      relation: 'manyToMany',
      target: BOOKCASE_UID,
    };
    await restart(() => writeSchemaFile('rt-shelf', shelfSchema));

    const bookcase = await documents<Doc>(ctx.server, BOOKCASE_UID, 'create', {
      data: { name: 'Bookcase 1' },
    });
    const shelf = await documents<Doc>(ctx.server, SHELF_UID, 'create', {
      data: { name: 'Shelf 1', alias: [bookcase.documentId] },
    });

    // The save deletes Bookcase, and Book.rack takes alias as its other side
    const res = await updateSchema({
      contentTypes: [
        { action: 'delete', uid: BOOKCASE_UID },
        contentType('update', 'rt-book', [
          nameAttribute('update', 'title'),
          attribute('update', 'shelf', relation('manyToOne', SHELF_UID, 'books')),
          attribute('create', 'rack', relation('manyToMany', SHELF_UID, 'alias')),
        ]),
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await waitForSave();

    expect((await attributesOf(BOOK_UID)).rack).toMatchObject({ inversedBy: 'alias' });
    expect((await attributesOf(SHELF_UID)).alias).toMatchObject({
      target: BOOK_UID,
      mappedBy: 'rack',
    });

    const book = await documents<Doc>(ctx.server, BOOK_UID, 'create', {
      data: { title: 'Book 1', rack: [shelf.documentId] },
    });
    const shelfWithAlias = await documents<Doc | null>(ctx.server, SHELF_UID, 'findOne', {
      documentId: shelf.documentId,
      populate: ['alias'],
    });
    expect(shelfWithAlias?.alias).toMatchObject([{ documentId: book.documentId }]);
  });

  test('writes one owner for a self pair on Shelf that takes the name of the inverse side of a deleted type', async () => {
    await createTypes();

    // Shelf.books is the inverse side of Book.shelf. The save deletes Book first, then gives
    // Shelf the self pair books / mates
    const res = await updateSchema({
      contentTypes: [
        { action: 'delete', uid: BOOK_UID },
        contentType('update', 'rt-shelf', [
          nameAttribute('update', 'name'),
          attribute('update', 'books', relation('manyToMany', SHELF_UID, 'mates')),
          attribute('create', 'mates', relation('manyToMany', SHELF_UID, 'books')),
        ]),
      ],
      components: [],
    });
    expect(res.statusCode).toBe(200);

    await waitForSave();

    const { books, mates } = await attributesOf(SHELF_UID);
    expect([books.inversedBy, mates.inversedBy].filter((name) => name !== undefined)).toHaveLength(
      1
    );
    expect([books.mappedBy, mates.mappedBy].filter((name) => name !== undefined)).toHaveLength(1);
  });
});
