import type { UID } from '@strapi/types';

import {
  createContentType,
  createContentTypes,
  deleteContentType,
  deleteContentTypes,
  editContentType,
} from '../content-types';
import { collectUnhandledRejections } from './unhandled-rejections';

const files = {
  schemas: new Set<string>(),
  apis: new Set<string>(),
  groups: 'before',
};

const builder = {
  contentTypes: new Map<string, any>(),
  createNewComponentUIDMap: jest.fn(() => ({})),
  createContentType: jest.fn(),
  createComponent: jest.fn(),
  editComponent: jest.fn(),
  createComponentAttributes: jest.fn(),
  editContentType: jest.fn(),
  deleteContentType: jest.fn(),
  assertRelationPairs: jest.fn(),
  writeFiles: jest.fn(),
  renameComponentRows: jest.fn(),
  rollback: jest.fn(),
};

const apiHandler = {
  backup: jest.fn(),
  clear: jest.fn(),
  rollback: jest.fn(),
  clearGenerated: jest.fn(),
  finalize: jest.fn(),
};

const contentStructure = {
  commitFromUpdate: jest.fn(),
};

jest.mock('../schema-builder', () => jest.fn(() => builder));
jest.mock('../../utils', () => ({
  getService: jest.fn((name) => (name === 'content-structure' ? contentStructure : apiHandler)),
}));
jest.mock('@strapi/generators', () => ({ generate: jest.fn() }));

const contentType: { uid: UID.ContentType; [key: string]: any } = {
  uid: 'api::article.article',
  apiName: 'article',
  kind: 'collectionType',
  info: { displayName: 'Article', singularName: 'article', pluralName: 'articles' },
  attributes: {},
};

const pluginContentType: { uid: UID.ContentType; [key: string]: any } = {
  ...contentType,
  uid: 'plugin::example.article',
  apiName: undefined,
  plugin: 'example',
};

const secondContentType: { uid: UID.ContentType; [key: string]: any } = {
  ...contentType,
  uid: 'api::category.category',
  apiName: 'category',
};

const createInput = {
  contentType: {
    uid: contentType.uid,
    displayName: 'Article',
    singularName: 'article',
    pluralName: 'articles',
    kind: 'collectionType' as const,
    attributes: {},
  },
  components: [],
};

describe('content type mutation compensation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    files.schemas = new Set([contentType.uid, secondContentType.uid, pluginContentType.uid]);
    files.apis = new Set(['article']);
    files.groups = 'before';

    builder.contentTypes = new Map([
      [contentType.uid, { schema: contentType }],
      [secondContentType.uid, { schema: secondContentType }],
      [pluginContentType.uid, { schema: pluginContentType }],
    ]);
    builder.createContentType.mockImplementation(() => ({
      uid: contentType.uid,
      schema: contentType,
    }));
    builder.editContentType.mockImplementation(() => ({
      uid: contentType.uid,
      schema: { ...contentType, kind: 'singleType' },
    }));
    builder.deleteContentType.mockImplementation((uid) => {
      files.schemas.delete(uid);
      return { uid };
    });
    builder.writeFiles.mockResolvedValue(true);
    // Like the real builder: `beforeCommit` runs inside the row transaction, and its
    // rejection propagates out of `renameComponentRows`.
    builder.renameComponentRows.mockImplementation(
      async ({ beforeCommit }: { beforeCommit?: () => Promise<unknown> } = {}) => beforeCommit?.()
    );
    builder.rollback.mockImplementation(async () => {
      files.schemas = new Set([contentType.uid, secondContentType.uid, pluginContentType.uid]);
    });
    apiHandler.backup.mockResolvedValue(undefined);
    apiHandler.clear.mockImplementation(async (uid) => {
      const apiName = uid === contentType.uid ? 'article' : undefined;
      if (apiName) files.apis.delete(apiName);
    });
    apiHandler.rollback.mockImplementation(async (uid) => {
      if (uid === contentType.uid) files.apis.add('article');
    });
    apiHandler.clearGenerated.mockImplementation(async (apiName) => {
      files.apis.delete(apiName);
    });
    apiHandler.finalize.mockResolvedValue(undefined);
    contentStructure.commitFromUpdate.mockImplementation(async () => {
      files.groups = 'after';
      return true;
    });

    jest.requireMock('@strapi/generators').generate.mockImplementation(async () => {
      files.apis.add('article');
    });

    global.strapi = {
      components: {},
      contentTypes: {
        [contentType.uid]: contentType,
        [pluginContentType.uid]: pluginContentType,
      },
      dirs: { app: { root: '/app' } },
      plugins: {
        'content-type-builder': { services: { 'api-handler': apiHandler } },
      },
      eventHub: { emit: jest.fn() },
      db: {
        query: jest.fn(() => ({
          count: jest.fn().mockResolvedValue(0),
          findOne: jest.fn().mockResolvedValue(null),
        })),
      },
      log: { error: jest.fn() },
    } as any;
  });

  it('rejects a direct call without displayName before touching the schema or API files', async () => {
    const { displayName, ...withoutDisplayName } = createInput.contentType;
    const { generate } = jest.requireMock('@strapi/generators');
    // An untyped (JavaScript) caller: the contract rejects this payload at compile time.
    const payloadWithoutDisplayName: any = {
      ...createInput,
      contentType: { ...withoutDisplayName, info: { displayName } },
    };

    await expect(createContentType(payloadWithoutDisplayName)).rejects.toThrow(
      'A content type requires a displayName'
    );

    expect(builder.createContentType).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
    expect(builder.writeFiles).not.toHaveBeenCalled();
  });

  it('rejects an invalid relation pair before generating the API', async () => {
    const { generate } = jest.requireMock('@strapi/generators');
    builder.assertRelationPairs.mockImplementationOnce(() => {
      throw new Error('invalid pair');
    });

    await expect(createContentType(createInput)).rejects.toThrow('invalid pair');

    expect(generate).not.toHaveBeenCalled();
    expect(builder.writeFiles).not.toHaveBeenCalled();
  });

  it('rejects an invalid relation pair before a kind switch backs up the API', async () => {
    builder.assertRelationPairs.mockImplementationOnce(() => {
      throw new Error('invalid pair');
    });

    await expect(
      editContentType(contentType.uid, {
        contentType: { ...contentType, kind: 'singleType', attributes: {} },
      })
    ).rejects.toThrow('invalid pair');

    expect(apiHandler.backup).not.toHaveBeenCalled();
    expect(builder.writeFiles).not.toHaveBeenCalled();
  });

  it('generates the API with the payload displayName', async () => {
    const { generate } = jest.requireMock('@strapi/generators');

    await createContentType(createInput);

    expect(generate).toHaveBeenCalledWith(
      'content-type',
      expect.objectContaining({ displayName: 'Article' }),
      expect.anything()
    );
    expect(builder.writeFiles).toHaveBeenCalledTimes(1);
  });

  it('skips API generation when the created content type names a plugin', async () => {
    await createContentType({
      ...createInput,
      contentType: { ...createInput.contentType, plugin: 'example' },
    });

    expect(jest.requireMock('@strapi/generators').generate).not.toHaveBeenCalled();
    expect(builder.writeFiles).toHaveBeenCalledTimes(1);
  });

  it('removes a generated API skeleton when standalone schema creation fails', async () => {
    files.schemas.delete(contentType.uid);
    files.apis.clear();
    builder.rollback.mockImplementationOnce(async () => {
      files.schemas = new Set([pluginContentType.uid]);
    });
    builder.writeFiles.mockRejectedValueOnce(new Error('schema write failed'));

    await expect(createContentType(createInput)).rejects.toThrow('schema write failed');

    expect(files.schemas).not.toContain(contentType.uid);
    expect(files.apis).not.toContain('article');
    expect(files.groups).toBe('before');
  });

  it('removes a partial standalone skeleton when generation fails before any schema directory exists', async () => {
    files.schemas.delete(contentType.uid);
    files.apis.clear();
    builder.rollback.mockRejectedValueOnce(new Error('schema directory does not exist'));
    jest.requireMock('@strapi/generators').generate.mockImplementationOnce(async () => {
      files.apis.add('article');
      throw new Error('generator failed');
    });

    await expect(createContentType(createInput)).rejects.toThrow('schema directory does not exist');

    expect(files.schemas).not.toContain(contentType.uid);
    expect(files.apis).not.toContain('article');
    expect(files.groups).toBe('before');
  });

  it('removes every generated skeleton and defers create events when a batch schema write fails', async () => {
    files.schemas.clear();
    files.apis.clear();
    builder.rollback.mockImplementationOnce(async () => {
      files.schemas = new Set();
    });
    builder.writeFiles.mockRejectedValueOnce(new Error('batch schema write failed'));

    await expect(createContentTypes([createInput])).rejects.toThrow('batch schema write failed');

    expect(files.schemas).toEqual(new Set());
    expect(files.apis).toEqual(new Set());
    expect(strapi.eventHub.emit).not.toHaveBeenCalled();
  });

  it('restores schema and API files and rejects when a kind switch cannot reconcile folders', async () => {
    builder.editContentType.mockImplementation(() => {
      files.schemas.delete(contentType.uid);
      files.schemas.add(`${contentType.uid}:singleType`);
      return { uid: contentType.uid, schema: { ...contentType, kind: 'singleType' } };
    });
    contentStructure.commitFromUpdate.mockRejectedValueOnce(new Error('groups write failed'));

    await expect(
      editContentType(contentType.uid, {
        contentType: { ...contentType, kind: 'singleType', attributes: {} },
      })
    ).rejects.toThrow('groups write failed');

    expect(files.schemas).toEqual(
      new Set([contentType.uid, secondContentType.uid, pluginContentType.uid])
    );
    expect(files.apis).toEqual(new Set(['article']));
    expect(files.groups).toBe('before');
    // The folder commit ran inside the row rewrite, so its failure rolled the rows back.
    expect(builder.writeFiles).toHaveBeenCalledWith({ renameComponentRows: false });
    await expect(builder.renameComponentRows.mock.results[0].value).rejects.toThrow(
      'groups write failed'
    );
    expect(builder.rollback).toHaveBeenCalledTimes(1);
  });

  it('commits the folders inside the row rewrite when a kind switch succeeds', async () => {
    await editContentType(contentType.uid, {
      contentType: { ...contentType, kind: 'singleType', attributes: {} },
    });

    expect(builder.writeFiles).toHaveBeenCalledWith({ renameComponentRows: false });
    expect(builder.renameComponentRows).toHaveBeenCalledWith({
      beforeCommit: expect.any(Function),
    });
    expect(contentStructure.commitFromUpdate).toHaveBeenCalledTimes(1);
    expect(contentStructure.commitFromUpdate).toHaveBeenCalledWith({
      deletedUids: new Set([contentType.uid]),
    });

    const [renameOrder] = builder.renameComponentRows.mock.invocationCallOrder;
    const [commitOrder] = contentStructure.commitFromUpdate.mock.invocationCallOrder;
    expect(renameOrder).toBeLessThan(commitOrder);
    expect(builder.rollback).not.toHaveBeenCalled();
  });

  it('emits the update event when a kind switch succeeds', async () => {
    await editContentType(contentType.uid, {
      contentType: { ...contentType, kind: 'singleType', attributes: {} },
    });

    expect(strapi.eventHub.emit).toHaveBeenCalledWith('content-type.update', {
      contentType: { uid: contentType.uid, schema: { ...contentType, kind: 'singleType' } },
    });
  });

  it('emits the update event when an edit that keeps the kind succeeds', async () => {
    await editContentType(contentType.uid, {
      contentType: { ...contentType, attributes: {} },
    });

    expect(strapi.eventHub.emit).toHaveBeenCalledWith('content-type.update', expect.anything());
  });

  it('rejects, and emits no event, when an edit that keeps the kind fails to write', async () => {
    // The builder already rolled the files back
    builder.writeFiles.mockResolvedValueOnce(false);

    await expect(
      editContentType(contentType.uid, { contentType: { ...contentType, attributes: {} } })
    ).rejects.toThrow('Invalid schema edition');

    expect(strapi.eventHub.emit).not.toHaveBeenCalled();
  });

  describe('collectionType to singleType entry guard', () => {
    type Row = { documentId: string; locale?: string; publishedAt: string | null };
    type Where = {
      documentId?: { $ne?: string; $null?: boolean; $notNull?: boolean };
      $or?: Where[];
    };

    // Rows here always carry a documentId, so `$null` never matches and `$notNull` always does
    const matches = (row: Row, where?: Where): boolean => {
      if (where === undefined) {
        return true;
      }
      if (where.$or !== undefined) {
        return where.$or.some((subWhere) => matches(row, subWhere));
      }
      const filter = where.documentId;
      if (filter === undefined || filter.$notNull === true) {
        return true;
      }
      if (filter.$null === true) {
        return false;
      }
      return row.documentId !== filter.$ne;
    };

    const mockRows = (rows: Row[]) => {
      strapi.db.query = jest.fn(() => ({
        count: jest.fn(async (params?: { where?: Where }) => {
          return rows.filter((row) => matches(row, params?.where)).length;
        }),
        findOne: jest.fn(async (params?: { where?: Where }) => {
          return rows.find((row) => matches(row, params?.where)) ?? null;
        }),
      })) as any;
    };

    const switchToSingleType = () =>
      editContentType(contentType.uid, {
        contentType: { ...contentType, kind: 'singleType', attributes: {} },
      });

    it('allows the switch when the only document has a draft and a published row', async () => {
      mockRows([
        { documentId: 'doc-1', publishedAt: null },
        { documentId: 'doc-1', publishedAt: '2026-01-01T00:00:00.000Z' },
      ]);

      await expect(switchToSingleType()).resolves.toBeDefined();
    });

    it('allows the switch when the only document exists in several locales', async () => {
      mockRows([
        { documentId: 'doc-1', locale: 'en', publishedAt: null },
        { documentId: 'doc-1', locale: 'en', publishedAt: '2026-01-01T00:00:00.000Z' },
        { documentId: 'doc-1', locale: 'fr', publishedAt: null },
        { documentId: 'doc-1', locale: 'fr', publishedAt: '2026-01-01T00:00:00.000Z' },
      ]);

      await expect(switchToSingleType()).resolves.toBeDefined();
    });

    it('rejects the switch when several documents exist', async () => {
      mockRows([
        { documentId: 'doc-1', publishedAt: null },
        { documentId: 'doc-2', publishedAt: null },
      ]);

      await expect(switchToSingleType()).rejects.toThrow(
        'You cannot convert a collectionType to a singleType when having multiple entries in DB'
      );
      expect(builder.editContentType).not.toHaveBeenCalled();
    });
  });

  it('rejects a crafted protected plugin deletion before it mutates schema or API files', async () => {
    await expect(deleteContentType(pluginContentType.uid)).rejects.toThrow(/not managed by CTB/);

    expect(files.schemas).toEqual(
      new Set([contentType.uid, secondContentType.uid, pluginContentType.uid])
    );
    expect(files.apis).toEqual(new Set(['article']));
    expect(apiHandler.backup).not.toHaveBeenCalled();
    expect(builder.deleteContentType).not.toHaveBeenCalled();
    expect(files.groups).toBe('before');
  });

  it('does not generate an app API skeleton while switching a plugin extension kind', async () => {
    builder.contentTypes.set(pluginContentType.uid, {
      schema: pluginContentType,
      plugin: 'example',
    });

    await editContentType(pluginContentType.uid, {
      contentType: { ...pluginContentType, kind: 'singleType', attributes: {} },
    });

    expect(jest.requireMock('@strapi/generators').generate).not.toHaveBeenCalled();
    expect(files.apis).toEqual(new Set(['article']));
    expect(files.groups).toBe('after');
  });

  it('restores all schemas and APIs and rejects when bulk folder reconciliation fails', async () => {
    contentStructure.commitFromUpdate.mockRejectedValueOnce(new Error('groups write failed'));

    await expect(deleteContentTypes([contentType.uid, secondContentType.uid])).rejects.toThrow(
      'groups write failed'
    );

    expect(files.schemas).toEqual(
      new Set([contentType.uid, secondContentType.uid, pluginContentType.uid])
    );
    expect(files.apis).toEqual(new Set(['article']));
    expect(files.groups).toBe('before');
  });

  it('only restores backups that completed when bulk backup fails partway through', async () => {
    apiHandler.backup
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('backup failed'));

    await expect(deleteContentTypes([contentType.uid, secondContentType.uid])).rejects.toThrow(
      'backup failed'
    );

    expect(files.schemas).toEqual(
      new Set([contentType.uid, secondContentType.uid, pluginContentType.uid])
    );
    expect(files.apis).toEqual(new Set(['article']));
    expect(apiHandler.rollback).toHaveBeenCalledWith(contentType.uid);
    expect(apiHandler.rollback).not.toHaveBeenCalledWith(secondContentType.uid);
    expect(files.groups).toBe('before');
  });

  it('logs a failing event listener instead of leaving an unhandled rejection', async () => {
    // A user listener that throws makes the event hub emit reject
    jest.mocked(strapi.eventHub.emit).mockRejectedValue(new Error('listener failed'));

    const rejections = await collectUnhandledRejections(async () => {
      await editContentType(contentType.uid, {
        contentType: { ...contentType, attributes: {} },
      });
      await deleteContentType(contentType.uid);
    });

    expect(rejections).toEqual([]);
    expect(strapi.eventHub.emit).toHaveBeenCalledTimes(2);
    expect(strapi.log.error).toHaveBeenCalledWith(
      'A content-type.update listener failed: listener failed'
    );
    expect(strapi.log.error).toHaveBeenCalledWith(
      'A content-type.delete listener failed: listener failed'
    );
  });

  it('logs a failing event listener after a kind switch instead of leaving an unhandled rejection', async () => {
    // A user listener that throws makes the event hub emit reject
    jest.mocked(strapi.eventHub.emit).mockRejectedValue(new Error('listener failed'));

    const rejections = await collectUnhandledRejections(async () => {
      await editContentType(contentType.uid, {
        contentType: { ...contentType, kind: 'singleType', attributes: {} },
      });
    });

    expect(rejections).toEqual([]);
    expect(strapi.eventHub.emit).toHaveBeenCalledTimes(1);
    expect(strapi.log.error).toHaveBeenCalledWith(
      'A content-type.update listener failed: listener failed'
    );
  });

  it('reports a committed deletion and emits its event when backup cleanup alone fails', async () => {
    apiHandler.finalize.mockRejectedValueOnce(new Error('backup cleanup failed'));

    await expect(deleteContentTypes([contentType.uid])).resolves.toBeUndefined();

    expect(files.schemas).toEqual(new Set([secondContentType.uid, pluginContentType.uid]));
    expect(files.apis).toEqual(new Set());
    expect(files.groups).toBe('after');
    expect(strapi.eventHub.emit).toHaveBeenCalledWith('content-type.delete', {
      contentType: { uid: contentType.uid },
    });
  });
});
