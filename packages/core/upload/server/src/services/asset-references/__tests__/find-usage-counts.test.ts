import { errors } from '@strapi/utils';
import type { Ability } from '@casl/ability';
import type { Core, UID } from '@strapi/types';

import { FILE_MODEL_UID, FOLDER_MODEL_UID } from '../../../constants';
import { getService } from '../../../utils';
import { createAssetReferencesService } from '..';

jest.mock('../../../utils');

const ARTICLE: UID.ContentType = 'api::article.article';
const IS_CREATOR = { createdBy: { id: 1 } };
const USED_FILES = 'used files subquery';

const files = [
  { id: 1, name: 'root.jpg', folderPath: null },
  { id: 2, name: 'nested.jpg', folderPath: '/1' },
];

type SetupOptions = {
  isAllowed?: boolean;
  /** The conditions of the upload read permission */
  conditions?: object;
  /** The number of files the conditions let through, per query */
  readable?: number;
};

const setup = ({ isAllowed = true, conditions = {}, readable = 0 }: SetupOptions = {}) => {
  // The folder holds nested.jpg and an unused file
  const countFiles = jest.fn(async ({ where }: { where: { $and?: unknown[] } }) =>
    where.$and?.includes(conditions) ? readable : 2
  );

  const queries: Record<string, object> = {
    [FILE_MODEL_UID]: {
      count: countFiles,
      findMany: jest.fn(async ({ where }) =>
        where.id
          ? files.filter(({ id }) => where.id.$in.includes(id))
          : [{ id: 2, name: 'nested.jpg' }]
      ),
    },
    [FOLDER_MODEL_UID]: {
      findMany: jest.fn(async ({ where }) =>
        [{ id: 4, path: '/1' }].filter(({ id }) => where.id.$in.includes(id))
      ),
    },
    [ARTICLE]: {
      findMany: jest.fn(async () => [
        { id: 10, documentId: 'doc-1', publishedAt: '2026-12-01', updatedAt: '2026-12-01' },
      ]),
    },
  };

  // Article 10 uses both files, in a required field
  const related = files.map(({ id }) => ({
    related_id: 10,
    related_type: ARTICLE,
    field: 'cover',
    file_id: id,
  }));
  const whereIn = jest.fn(async (_column: string, ids: number[]) =>
    related.filter((row) => ids.includes(row.file_id))
  );

  const article = {
    uid: ARTICLE,
    options: { draftAndPublish: true },
    attributes: { title: { type: 'string' }, cover: { type: 'media', required: true } },
  };

  const strapi = {
    contentTypes: { [ARTICLE]: article },
    components: {},
    getModel: () => article,
    localization: { isLocalizedContentType: () => false },
    plugin: () => ({
      service: () => ({ findConfiguration: async () => ({ settings: { mainField: 'title' } }) }),
    }),
    service: () => ({
      createPermissionsManager: () => ({
        isAllowed,
        addPermissionsQueryTo: () => ({ filters: conditions }),
      }),
    }),
    db: {
      query: (uid: string) => queries[uid],
      getConnection: () => ({ select: () => ({ whereIn }) }),
      metadata: {
        identifiers: { FIELD_COLUMN: 'field' },
        get: () => ({
          attributes: {
            related: {
              joinTable: {
                name: 'files_related_mph',
                joinColumn: { name: 'file_id' },
                morphColumn: {
                  idColumn: { name: 'related_id' },
                  typeColumn: { name: 'related_type' },
                },
              },
            },
          },
        }),
      },
    },
  } as unknown as Core.Strapi;

  const service = createAssetReferencesService({ strapi });
  // Test double: the permissions manager above does not read the ability.
  const userAbility = {} as unknown as Ability;

  return {
    countFiles,
    findUsageCounts: (selection: { fileIds?: number[]; folderIds?: number[] }) =>
      service.findUsageCounts({ fileIds: [], folderIds: [], userAbility, ...selection }),
  };
};

describe('findUsageCounts', () => {
  beforeEach(() => {
    jest.mocked(getService).mockReturnValue({
      getUsedFileIdsSubquery: () => USED_FILES,
    } as unknown as ReturnType<typeof getService>);
  });

  test('counts a selection of files and folders, with a root file without a folder path', async () => {
    const { findUsageCounts, countFiles } = setup();

    await expect(findUsageCounts({ fileIds: [1], folderIds: [4] })).resolves.toEqual({
      data: {
        files: [{ id: 1, name: 'root.jpg', documents: 1 }],
        folders: [
          {
            id: 4,
            assets: 2,
            documents: 1,
            usedFiles: [{ id: 2, name: 'nested.jpg', documents: 1 }],
          },
        ],
      },
      meta: { counts: { assets: 3, usedAssets: 2, total: 1, published: 1, requiredField: 1 } },
    });
    // Only the files of the folder: no permission query without a condition
    expect(countFiles).toHaveBeenCalledTimes(1);
  });

  test('lists the unknown files and folders', async () => {
    const { findUsageCounts } = setup();

    const error = await findUsageCounts({ fileIds: [1, 98], folderIds: [4, 99] }).catch((e) => e);

    expect(error).toBeInstanceOf(errors.ValidationError);
    expect(error.details).toEqual({ unknownFileIds: [98], unknownFolderIds: [99] });
  });

  test('is forbidden without the upload read permission', async () => {
    const { findUsageCounts } = setup({ isAllowed: false });

    await expect(findUsageCounts({ fileIds: [1] })).rejects.toThrow(errors.ForbiddenError);
  });

  test('is forbidden when the conditions exclude a selected file', async () => {
    const { findUsageCounts, countFiles } = setup({ conditions: IS_CREATOR, readable: 1 });

    await expect(findUsageCounts({ fileIds: [1, 2] })).rejects.toThrow(errors.ForbiddenError);
    expect(countFiles).toHaveBeenCalledWith({
      where: { $and: [{ id: { $in: [1, 2] } }, IS_CREATOR] },
    });
  });

  test('is forbidden when the conditions exclude a file of a selected folder', async () => {
    const { findUsageCounts } = setup({ conditions: IS_CREATOR, readable: 1 });

    await expect(findUsageCounts({ folderIds: [4] })).rejects.toThrow(errors.ForbiddenError);
  });

  test('counts the files that the conditions let through', async () => {
    const { findUsageCounts } = setup({ conditions: IS_CREATOR, readable: 2 });

    const { meta } = await findUsageCounts({ fileIds: [1, 2], folderIds: [4] });

    expect(meta.counts).toMatchObject({ assets: 3, usedAssets: 2, total: 1 });
  });
});
