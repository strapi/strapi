import { sortBy } from 'lodash';
import type { Core } from '@strapi/types';
import { errors, strings, setCreatorFields } from '@strapi/utils';
import { FOLDER_MODEL_UID, FILE_MODEL_UID } from '../constants';
import { getService } from '../utils';
import { replacePathPrefix } from '../utils/folder-path';
import { isIntegerId } from '../utils/integer-id';
import { AUDITED_EVENTS } from '../audit-logs';

import type { File, Folder } from '../types';
import type { FolderService } from '../types/services';

/**
 * A node of the folder tree: `Folder.children` holds ids, a node's children hold nodes.
 */
type FolderNode = Partial<Omit<Folder, 'children'>> & {
  children: FolderNode[];
};

type FolderMap = {
  [key: string]: FolderNode;
};

type DeleteByIdsOptions = {
  validateFiles?: (files: File[]) => Promise<void>;
};

const setPathIdAndPath = async (folder: Pick<Folder, 'parent'>) => {
  const { max } = await strapi.db
    .queryBuilder(FOLDER_MODEL_UID)
    .max('pathId')
    .first()
    .execute<{ max: number }>();

  const pathId = max + 1;
  let parentPath = '/';
  if (folder.parent) {
    const parentFolder = await strapi.db
      .query(FOLDER_MODEL_UID)
      .findOne({ where: { id: folder.parent } });

    // Request validation checks the parent exists, but it can be deleted (e.g. by another admin)
    // before this lookup runs. Answer like the validation does instead of crashing on `null.path`.
    if (parentFolder === null) {
      throw new errors.ValidationError('parent folder does not exist');
    }

    parentPath = parentFolder.path;
  }

  return Object.assign(folder, {
    pathId,
    path: strings.joinBy('/', parentPath, `${pathId}`),
  });
};

const create = async (
  folderData: Pick<Folder, 'name' | 'parent'>,
  opts?: { user: { id: string | number } }
) => {
  const folderService = getService('folder');

  const { user } = opts || {};

  let enrichedFolder = await folderService.setPathIdAndPath(folderData);
  if (user) {
    enrichedFolder = await setCreatorFields({ user })(enrichedFolder);
  }

  const folder = await strapi.db.query(FOLDER_MODEL_UID).create({ data: enrichedFolder });

  strapi.eventHub.emit('media-folder.create', { folder });

  return folder;
};

/**
 * Recursively delete folders and included files
 * @param ids ids of the folders to delete
 * @returns {Promise<Object[]>}
 */
const deleteByIds = async (ids: number[] = [], { validateFiles }: DeleteByIdsOptions = {}) => {
  const folders = await strapi.db.query(FOLDER_MODEL_UID).findMany({ where: { id: { $in: ids } } });
  if (folders.length === 0) {
    return {
      folders: [],
      totalFolderNumber: 0,
      totalFileNumber: 0,
    };
  }

  const pathsToDelete = folders.map((folder) => folder.path);

  // delete files
  const filesToDelete = await strapi.db.query(FILE_MODEL_UID).findMany({
    where: {
      $or: pathsToDelete.flatMap((path) => [
        { folderPath: { $eq: path } },
        { folderPath: { $startsWith: `${path}/` } },
      ]),
    },
  });

  // A folder deletion cascades to every file in its subtree. Let callers enforce
  // request-scoped permissions against the complete set before the first destructive action.
  await validateFiles?.(filesToDelete);

  await Promise.all(filesToDelete.map((file: File) => getService('upload').remove(file)));

  // delete folders and subfolders
  const { count: totalFolderNumber } = await strapi.db.query(FOLDER_MODEL_UID).deleteMany({
    where: {
      $or: pathsToDelete.flatMap((path) => [
        { path: { $eq: path } },
        { path: { $startsWith: `${path}/` } },
      ]),
    },
  });

  strapi.eventHub.emit('media-folder.delete', { folders });
  folders.forEach((folder: Folder) => {
    strapi.eventHub.emit(AUDITED_EVENTS.FOLDER_DELETE_AUDIT, { folder });
  });

  return {
    folders,
    totalFolderNumber,
    totalFileNumber: filesToDelete.length,
  };
};

/**
 * Update name and location of a folder and its belonging folders and files
 */
const update = async (
  id: number,
  {
    name,
    parent,
  }: {
    name: string;
    /**
     * Omit to rename in place: the name-only branch skips the transaction that rewrites
     * descendant paths. Pass a number to re-parent, or null to move to the root.
     */
    parent?: number | null;
  },
  { user }: { user: { id: string | number } }
) => {
  // only name is updated
  if (parent === undefined) {
    const existingFolder = await strapi.db
      .query(FOLDER_MODEL_UID)
      .findOne({ where: { id }, populate: { parent: { select: ['id', 'name'] } } });

    if (!existingFolder) {
      return undefined;
    }

    const newFolder = setCreatorFields({ user, isEdition: true })({ name, parent });

    if (parent === undefined) {
      const folder = await strapi.db
        .query(FOLDER_MODEL_UID)
        .update({ where: { id }, data: newFolder });

      strapi.eventHub.emit('media-folder.update', {
        folder: { ...folder, parent: existingFolder.parent ?? null },
        previous: existingFolder,
      });

      return folder;
    }
    // location is updated => using transaction
  } else {
    const previous = await strapi.db
      .query(FOLDER_MODEL_UID)
      .findOne({ where: { id }, populate: { parent: { select: ['id', 'name'] } } });

    if (!previous) {
      return undefined;
    }

    const trx = await strapi.db.transaction();
    try {
      // fetch existing folder
      const existingFolder = await strapi.db
        .queryBuilder(FOLDER_MODEL_UID)
        .select(['pathId', 'path'])
        .where({ id })
        .transacting(trx.get())
        .forUpdate()
        .first()
        .execute<Folder | undefined>();

      // Answer like the rename does (404), instead of failing on the path rewrite below.
      if (existingFolder === undefined || existingFolder === null) {
        await trx.rollback();
        return undefined;
      }

      const folderTable = strapi.getModel(FOLDER_MODEL_UID).collectionName;
      const fileTable = strapi.getModel(FILE_MODEL_UID).collectionName;
      const folderPathColumnName =
        // @ts-expect-error - no dynamic types
        strapi.db.metadata.get(FILE_MODEL_UID).attributes.folderPath.columnName;
      // @ts-expect-error - no dynamic types
      const pathColumnName = strapi.db.metadata.get(FOLDER_MODEL_UID).attributes.path.columnName;

      // fetch destinationFolder path
      let destinationFolderPath = '/';
      if (parent !== null) {
        // A share lock keeps the destination from being deleted or moved until the move commits,
        // and still lets other requests create subfolders or upload files into it (their foreign
        // key checks take a compatible lock). SQLite ignores the clause: it serializes writers.
        const destinationFolder: Record<string, string> | undefined = await strapi.db
          .getConnection(folderTable)
          .transacting(trx.get())
          .select(pathColumnName)
          .where('id', parent)
          .forShare()
          .first();

        // Request validation checks the parent exists, but it can be deleted (e.g. by another admin)
        // before this lookup runs. Answer like the validation does, before linking to it; the catch
        // rolls back.
        if (destinationFolder === undefined || destinationFolder === null) {
          throw new errors.ValidationError('parent folder does not exist');
        }

        destinationFolderPath = destinationFolder[pathColumnName];
      }

      // update parent folder (delete + insert; upsert not possible)
      // @ts-expect-error - no dynamic types
      const { joinTable } = strapi.db.metadata.get(FOLDER_MODEL_UID).attributes.parent;
      await strapi.db
        .queryBuilder(joinTable.name)
        .transacting(trx.get())
        .delete()
        .where({ [joinTable.joinColumn.name]: id })
        .execute();

      if (parent !== null) {
        await strapi.db
          .queryBuilder(joinTable.name)
          .transacting(trx.get())
          .insert({ [joinTable.inverseJoinColumn.name]: parent, [joinTable.joinColumn.name]: id })
          .where({ [joinTable.joinColumn.name]: id })
          .execute();
      }

      // update folders below
      await strapi.db
        .getConnection(folderTable)
        .transacting(trx.get())
        .where(pathColumnName, existingFolder.path)
        .orWhere(pathColumnName, 'like', `${existingFolder.path}/%`)
        .update(
          pathColumnName,
          replacePathPrefix(
            pathColumnName,
            existingFolder.path,
            strings.joinBy('/', destinationFolderPath, `${existingFolder.pathId}`)
          )
        );

      // update files below
      await strapi.db
        .getConnection(fileTable)
        .transacting(trx.get())
        .where(folderPathColumnName, existingFolder.path)
        .orWhere(folderPathColumnName, 'like', `${existingFolder.path}/%`)
        .update(
          folderPathColumnName,
          replacePathPrefix(
            folderPathColumnName,
            existingFolder.path,
            strings.joinBy('/', destinationFolderPath, `${existingFolder.pathId}`)
          )
        );

      await trx.commit();
    } catch (e) {
      await trx.rollback();
      throw e;
    }

    // update less critical information (name + updatedBy)
    const newFolder = setCreatorFields({ user, isEdition: true })({ name });

    const folder = await strapi.db
      .query(FOLDER_MODEL_UID)
      .update({ where: { id }, data: newFolder });

    const parentFolder =
      parent === null
        ? null
        : await strapi.db
            .query(FOLDER_MODEL_UID)
            .findOne({ where: { id: parent }, select: ['id', 'name'] });

    strapi.eventHub.emit('media-folder.update', {
      folder: { ...folder, parent: parentFolder },
      previous,
    });
    return folder;
  }
};

/**
 * Check if a folder exists in database
 * @param params query params to find the folder
 * @returns {Promise<boolean>}
 */
const exists = async (params = {}) => {
  const count = await strapi.db.query(FOLDER_MODEL_UID).count({ where: params });
  return count > 0;
};

/**
 * Maps each folder `path` (made of `pathId`s, e.g. `/1/4/7`) to the same path made of
 * folder names (e.g. `/Clients/Acme/2026`), with a single query for all the ancestors.
 */
const getNamePaths = async (paths: (string | null)[]): Promise<Record<string, string>> => {
  const validPaths = paths.filter((path): path is string => typeof path === 'string');
  const segmentsByPath = validPaths.map((path) => path.split('/').filter(Boolean));
  const pathIds = [...new Set(segmentsByPath.flat())].filter(isIntegerId).map(Number);

  const ancestors: Pick<Folder, 'pathId' | 'name'>[] = pathIds.length
    ? await strapi.db
        .query(FOLDER_MODEL_UID)
        .findMany({ select: ['pathId', 'name'], where: { pathId: { $in: pathIds } } })
    : [];

  const nameByPathId = new Map(ancestors.map(({ pathId, name }) => [String(pathId), name]));

  return Object.fromEntries(
    validPaths.map((path, index) => [
      path,
      `/${segmentsByPath[index]
        .map((pathId) => nameByPathId.get(pathId))
        .filter((name) => name !== undefined)
        .join('/')}`,
    ])
  );
};

/**
 * Returns the nested structure of folders
 * @returns {Promise<array>}
 */
const getStructure = async () => {
  // @ts-expect-error - no dynamic types
  const { joinTable } = strapi.db.metadata.get(FOLDER_MODEL_UID).attributes.parent;
  const qb = strapi.db.queryBuilder(FOLDER_MODEL_UID);
  const alias = qb.getAlias();
  const folders = (await qb
    .select(['id', 'name', `${alias}.${joinTable.inverseJoinColumn.name} as parent`])
    .join({
      alias,
      referencedTable: joinTable.name,
      referencedColumn: joinTable.joinColumn.name,
      rootColumn: joinTable.joinColumn.referencedColumn,
      rootTable: qb.alias,
    })
    .execute({ mapResults: false })) as Folder[];

  const folderMap: FolderMap = {
    null: { children: [] },
  };

  folders.forEach((f) => {
    folderMap[f.id] = { ...f, children: [] };
  });

  folders.forEach((f) => {
    const parentId = f.parent || 'null';

    if (!folderMap[parentId]) {
      folderMap[parentId] = { children: [] };
    }

    folderMap[parentId].children.push(folderMap[f.id]);
    delete folderMap[f.id].parent;
  });

  // Sort each children list once the tree is assembled. Re-sorting a parent's
  // list on every insertion made the cost quadratic in its number of children.
  Object.values(folderMap).forEach((node) => {
    node.children = sortBy(node.children, 'name');
  });

  return folderMap.null.children;
};

export default {
  create,
  /**
   * Whether a folder matches these `where` parameters.
   *
   * @internal
   */
  exists,
  deleteByIds,
  update,
  setPathIdAndPath,
  getStructure,
  getNamePaths,
  // setPathIdAndPath and getStructure are checked by name only until develop types them as the
  // contract does: setPathIdAndPath returns the folder it is given (generic), and getStructure
  // resolves to FolderStructureNode[] (D02).
} satisfies Core.Implements<
  Omit<FolderService, 'setPathIdAndPath' | 'getStructure'> &
    Record<'setPathIdAndPath' | 'getStructure', unknown>
>;
