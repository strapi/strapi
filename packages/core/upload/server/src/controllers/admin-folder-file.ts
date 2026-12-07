import { errors, strings } from '@strapi/utils';
import { drizzleOrm } from '@strapi/database';

import type { Context } from 'koa';

import { getService } from '../utils';
import { ACTIONS, FOLDER_MODEL_UID, FILE_MODEL_UID } from '../constants';
import { FolderContainsUnauthorizedAssetsError } from '../errors';
import {
  validateDeleteManyFoldersFiles,
  validateMoveManyFoldersFiles,
} from './validation/admin/folder-file';
import { emitMediaMoves, readMediaMoves, type MediaMoveEvent } from '../audit-logs';

import type { File, Folder } from '../types';

const { eq, inArray, like, or, sql } = drizzleOrm;

/**
 * The number of rows of `table` that `where` matches, in the move transaction: the number of rows
 * an update with the same condition changes.
 */
const countRows = async (trx: unknown, table: any, where: ReturnType<typeof or>) => {
  const [row] = await strapi.db
    .drizzle(trx)
    .select({ count: sql<number>`count(*)`.mapWith(Number) })
    .from(table)
    .where(where);

  return row?.count ?? 0;
};

export default {
  async deleteMany(ctx: Context) {
    const { body } = ctx.request;
    const {
      state: { userAbility },
    } = ctx;

    const pmFolder = strapi.service('admin::permission').createPermissionsManager({
      ability: ctx.state.userAbility,
      model: FOLDER_MODEL_UID,
    });

    const pmFile = strapi.service('admin::permission').createPermissionsManager({
      ability: userAbility,
      action: ACTIONS.update,
      model: FILE_MODEL_UID,
    });

    await validateDeleteManyFoldersFiles(body);

    const fileService = getService('file');
    const folderService = getService('folder');

    const { fileIds = [], folderIds = [] } = body;

    const canDeleteFiles = async (files: File[]) => {
      const ids = [...new Set(files.map(({ id }) => id))];

      if (ids.length === 0) {
        return true;
      }

      const query = pmFile.addPermissionsQueryTo({ filters: { id: { $in: ids } } });
      const permittedFiles = await strapi.db.query(FILE_MODEL_UID).findMany({
        select: ['id'],
        where: query.filters,
      });

      return permittedFiles.length === ids.length;
    };

    // https://github.com/strapi/strapi/issues/27649
    // Validate explicitly selected files before deleting a folder. Otherwise a mixed request
    // could delete permitted files first and only then discover a forbidden file in the folder.
    if (fileIds.length > 0) {
      const selectedFiles = await strapi.db.query(FILE_MODEL_UID).findMany({
        where: { id: { $in: fileIds } },
      });

      if (!(await canDeleteFiles(selectedFiles))) {
        throw new errors.ForbiddenError();
      }
    }

    const {
      folders: deletedFolders,
      totalFolderNumber,
      totalFileNumber,
    } = await folderService.deleteByIds(folderIds, {
      async validateFiles(files) {
        if (!(await canDeleteFiles(files))) {
          throw new FolderContainsUnauthorizedAssetsError();
        }
      },
    });
    const deletedFiles = await fileService.deleteByIds(fileIds);

    if (deletedFiles.length + deletedFolders.length > 1) {
      await getService('metrics').trackUsage('didBulkDeleteMediaLibraryElements', {
        eventProperties: {
          rootFolderNumber: deletedFolders.length,
          rootAssetNumber: deletedFiles.length,
          totalFolderNumber,
          totalAssetNumber: totalFileNumber + deletedFiles.length,
        },
      });
    }

    ctx.body = {
      data: {
        files: await pmFile.sanitizeOutput(deletedFiles, { action: ACTIONS.read }),
        folders: await pmFolder.sanitizeOutput(deletedFolders),
      },
    };
  },
  async moveMany(ctx: Context) {
    const { body } = ctx.request;
    const {
      state: { userAbility },
    } = ctx;

    const pmFolder = strapi.service('admin::permission').createPermissionsManager({
      ability: ctx.state.userAbility,
      model: FOLDER_MODEL_UID,
    });

    const pmFile = strapi.service('admin::permission').createPermissionsManager({
      ability: userAbility,
      action: ACTIONS.read,
      model: FILE_MODEL_UID,
    });

    await validateMoveManyFoldersFiles(body);
    const { folderIds = [], fileIds = [], destinationFolderId } = body;

    let totalFolderNumber = 0;
    let totalFileNumber = 0;
    let moves: MediaMoveEvent[] = [];

    const trx = await strapi.db.transaction();
    try {
      // fetch folders
      const existingFolders = await strapi.db
        .queryBuilder(FOLDER_MODEL_UID)
        .select(['id', 'name', 'pathId', 'path'])
        .where({ id: { $in: folderIds } })
        .transacting(trx.get())
        .forUpdate()
        .execute<Folder[]>();

      // fetch files
      const existingFiles = await strapi.db
        .queryBuilder(FILE_MODEL_UID)
        .select(['id', 'name'])
        .where({ id: { $in: fileIds } })
        .transacting(trx.get())
        .forUpdate()
        .execute<File[]>();

      // fetch destinationFolder path
      let destinationFolderPath = '/';
      if (destinationFolderId !== null) {
        const destinationFolder = await strapi.db
          .queryBuilder(FOLDER_MODEL_UID)
          .select('path')
          .where({ id: destinationFolderId })
          .transacting(trx.get())
          .first()
          .execute<Folder | undefined>();

        // Request validation checks the destination exists, but it can be deleted (e.g. by another
        // admin) before this lookup runs. Answer like the validation does; the catch rolls back.
        if (destinationFolder === undefined || destinationFolder === null) {
          throw new errors.ValidationError('destination folder does not exist');
        }

        destinationFolderPath = destinationFolder.path;
      }

      const fileTable = strapi.getModel(FILE_MODEL_UID).collectionName;
      const folderTable = strapi.getModel(FOLDER_MODEL_UID).collectionName;
      const folderPathColName =
        // @ts-expect-error - no dynamic typings for the models
        strapi.db.metadata.get(FILE_MODEL_UID).attributes.folderPath.columnName;
      // @ts-expect-error - no dynamic typings for the models
      const pathColName = strapi.db.metadata.get(FOLDER_MODEL_UID).attributes.path.columnName;

      // Read before the write: the audit log records where each item was.
      const fileFolderAttribute = strapi.db.metadata.get(FILE_MODEL_UID).attributes.folder;
      const folderParentAttribute = strapi.db.metadata.get(FOLDER_MODEL_UID).attributes.parent;
      moves = await readMediaMoves(
        (tableName) => ({
          select: (...columns) => ({
            whereIn(column, values) {
              if (tableName === undefined) {
                throw new Error('Cannot read the media moves of a model without a table');
              }
              const table = strapi.db.table(tableName) as any;
              return strapi.db
                .drizzle(trx)
                .select(Object.fromEntries(columns.map((name) => [name, table[name]])))
                .from(table)
                .where(inArray(table[column], values));
            },
          }),
        }),
        {
          files: existingFiles,
          folders: existingFolders,
          destinationFolderId,
          // @ts-expect-error - no dynamic typings for the models
          fileFolderJoinTable: fileFolderAttribute.joinTable,
          // @ts-expect-error - no dynamic typings for the models
          folderParentJoinTable: folderParentAttribute.joinTable,
          folderTable,
        }
      );

      if (existingFolders.length > 0) {
        // update folders' parent relation
        // @ts-expect-error - no dynamic typings for the models
        const { joinTable } = strapi.db.metadata.get(FOLDER_MODEL_UID).attributes.parent;
        await strapi.db
          .queryBuilder(joinTable.name)
          .transacting(trx.get())
          .delete()
          .where({ [joinTable.joinColumn.name]: { $in: folderIds } })
          .execute();

        if (destinationFolderId !== null) {
          await strapi.db
            .queryBuilder(joinTable.name)
            .transacting(trx.get())
            .insert(
              existingFolders.map((folder) => ({
                [joinTable.inverseJoinColumn.name]: destinationFolderId,
                [joinTable.joinColumn.name]: folder.id,
              }))
            )
            .execute();
        }

        const folders = strapi.db.table(folderTable as string) as any;
        const files = strapi.db.table(fileTable as string) as any;

        for (const existingFolder of existingFolders) {
          const newPath = strings.joinBy('/', destinationFolderPath, `${existingFolder.pathId}`);
          const start = existingFolder.path.length + 1;

          // Replaces the moved folder's path at the start of `column` with its new path
          const replacePath = (column: unknown) => {
            switch (strapi.db.dialect.client) {
              case 'sqlite':
                return sql`${newPath} || SUBSTRING(${column}, ${start})`;
              case 'postgres':
                return sql`CONCAT(${newPath}::TEXT, SUBSTRING(${column}, ${start}::INTEGER))`;
              default:
                return sql`CONCAT(${newPath}, SUBSTRING(${column}, ${start}))`;
            }
          };

          // The folder itself and the folders below
          const folderRows = or(
            eq(folders[pathColName], existingFolder.path),
            like(folders[pathColName], `${existingFolder.path}/%`)
          );
          // The files below
          const fileRows = or(
            eq(files[folderPathColName], existingFolder.path),
            like(files[folderPathColName], `${existingFolder.path}/%`)
          );

          // update path for folders themselves & folders below
          totalFolderNumber = await countRows(trx, folders, folderRows);
          await strapi.db
            .drizzle(trx)
            .update(folders)
            .set({ [pathColName]: replacePath(folders[pathColName]) })
            .where(folderRows);

          // update path of files below
          totalFileNumber = await countRows(trx, files, fileRows);
          await strapi.db
            .drizzle(trx)
            .update(files)
            .set({ [folderPathColName]: replacePath(files[folderPathColName]) })
            .where(fileRows);
        }
      }

      if (existingFiles.length > 0) {
        // update files' folder relation (delete + insert; upsert not possible)
        // @ts-expect-error - no dynamic typings for the models
        const fileJoinTable = strapi.db.metadata.get(FILE_MODEL_UID).attributes.folder.joinTable;
        await strapi.db
          .queryBuilder(fileJoinTable.name)
          .transacting(trx.get())
          .delete()
          .where({ [fileJoinTable.joinColumn.name]: { $in: fileIds } })
          .execute();

        if (destinationFolderId !== null) {
          await strapi.db
            .queryBuilder(fileJoinTable.name)
            .transacting(trx.get())
            .insert(
              existingFiles.map((file) => ({
                [fileJoinTable.inverseJoinColumn.name]: destinationFolderId,
                [fileJoinTable.joinColumn.name]: file.id,
              }))
            )
            .execute();
        }

        // update files main fields (path + updatedBy)
        const files = strapi.db.table(fileTable as string) as any;
        await strapi.db
          .drizzle(trx)
          .update(files)
          .set({ [folderPathColName]: destinationFolderPath })
          .where(inArray(files.id, fileIds));
      }

      await trx.commit();
    } catch (e) {
      await trx.rollback();
      throw e;
    }

    emitMediaMoves({ strapi }, moves).catch((error) => {
      strapi.log.error(`Could not record media moves in audit logs: ${error?.message ?? error}`);
    });

    const updatedFolders = await strapi.db.query(FOLDER_MODEL_UID).findMany({
      where: { id: { $in: folderIds } },
    });

    const updatedFiles = await strapi.db.query(FILE_MODEL_UID).findMany({
      where: { id: { $in: fileIds } },
    });

    await getService('metrics').trackUsage('didBulkMoveMediaLibraryElements', {
      eventProperties: {
        rootFolderNumber: updatedFolders.length,
        rootAssetNumber: updatedFiles.length,
        totalFolderNumber,
        totalAssetNumber: totalFileNumber + updatedFiles.length,
      },
    });

    ctx.body = {
      data: {
        files: await pmFile.sanitizeOutput(updatedFiles),
        folders: await pmFolder.sanitizeOutput(updatedFolders),
      },
    };
  },
};
