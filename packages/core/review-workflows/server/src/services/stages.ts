import type { Core, UID } from '@strapi/types';
import { async, errors } from '@strapi/utils';
import { pick, map, isEqual } from 'lodash';
import type { StagePermission } from '../../../shared/contracts/review-workflows';
import { STAGE_MODEL_UID, ENTITY_STAGE_ATTRIBUTE, ERRORS } from '../constants/workflows';
import { getService } from '../utils';

interface PopulatedPermission {
  role: number | { id: number };
  action: string;
  actionParameters?: { from?: number; to?: number };
}

const { ApplicationError, ValidationError } = errors;
const sanitizedStageFields = ['id', 'name', 'workflow', 'color'];
const sanitizeStageFields = (stage: Record<string, unknown>) => pick(stage, sanitizedStageFields);

export default ({ strapi }: { strapi: Core.Strapi }) => {
  const metrics = getService('workflow-metrics', { strapi });
  const stagePermissionsService = getService('stage-permissions', { strapi });

  /**
   * Returns the table linking the entities of a content type to their stage, or undefined when
   * the content type no longer exists or has no stage attribute
   */
  const getEntityStageJoinTable = (contentTypeUID: UID.ContentType) => {
    if (strapi.db.metadata.has(contentTypeUID) === false) {
      return undefined;
    }

    const { attributes } = strapi.db.metadata.get(contentTypeUID) as any;
    return attributes[ENTITY_STAGE_ATTRIBUTE]?.joinTable;
  };

  return {
    find({ workflowId, populate }: any) {
      return strapi.db.query(STAGE_MODEL_UID).findMany({
        where: { workflow: workflowId },
        populate,
      });
    },

    findById(id: string | number, { workflowId, populate }: any = {}) {
      return strapi.db.query(STAGE_MODEL_UID).findOne({
        where: workflowId === undefined ? { id } : { id, workflow: workflowId },
        populate,
      });
    },

    async createMany(stagesList: any, { fields }: any = {}) {
      const params = { select: fields ?? '*' };

      const stages = await Promise.all(
        stagesList.map((stage: any) =>
          strapi.db.query(STAGE_MODEL_UID).create({
            data: sanitizeStageFields(stage),
            ...params,
          })
        )
      );

      await async.reduce(stagesList)(async (_, stage, idx) => {
        const stageId = stages[idx].id;
        const allPermissionIds: number[] = [];

        // Register "from" permissions
        if (stage.fromPermissions && stage.fromPermissions.length > 0) {
          const fromPermissions = await async.map(
            stage.fromPermissions,
            (permission: StagePermission) =>
              stagePermissionsService.register({
                roleId: permission.role,
                action: permission.action,
                fromStage: stageId,
              })
          );
          allPermissionIds.push(...fromPermissions.flat().map((p: { id: number }) => p.id));
        }

        // Register "to" permissions
        if (stage.toPermissions && stage.toPermissions.length > 0) {
          const toPermissions = await async.map(
            stage.toPermissions,
            (permission: StagePermission) =>
              stagePermissionsService.registerTo({
                roleId: permission.role,
                action: permission.action,
                toStage: stageId,
              })
          );
          allPermissionIds.push(...toPermissions.flat().map((p: { id: number }) => p.id));
        }

        if (allPermissionIds.length > 0) {
          await strapi.db.query(STAGE_MODEL_UID).update({
            where: { id: stageId },
            data: {
              permissions: allPermissionIds,
            },
          });
        }
      }, []);

      metrics.sendDidCreateStage();

      return stages;
    },

    async update(srcStage: any, destStage: any) {
      const stageId = destStage.id;
      const hasPermissionChanges = destStage.fromPermissions || destStage.toPermissions;

      let allPermissionIds: number[];

      if (hasPermissionChanges) {
        // Delete all old permissions (both from and to) when either type changes
        await this.deleteStagePermissions([srcStage]);

        allPermissionIds = [];

        const extractRoleId = (p: PopulatedPermission): number =>
          typeof p.role === 'object' ? p.role.id : p.role;

        // Re-register "from" permissions (fall back to existing "from" entries from DB)
        const fromPerms =
          destStage.fromPermissions ??
          (srcStage?.permissions ?? [])
            .filter((p: PopulatedPermission) => p.actionParameters?.from)
            .map((p: PopulatedPermission) => ({ role: extractRoleId(p), action: p.action }));

        if (fromPerms.length > 0) {
          const registered = await async.map(fromPerms, (permission: StagePermission) =>
            stagePermissionsService.register({
              roleId: permission.role,
              action: permission.action,
              fromStage: stageId,
            })
          );
          allPermissionIds.push(...registered.flat().map((p: { id: number }) => p.id));
        }

        // Re-register "to" permissions (fall back to existing "to" entries from DB)
        const toPerms =
          destStage.toPermissions ??
          (srcStage?.permissions ?? [])
            .filter((p: PopulatedPermission) => p.actionParameters?.to)
            .map((p: PopulatedPermission) => ({ role: extractRoleId(p), action: p.action }));

        if (toPerms.length > 0) {
          const registered = await async.map(toPerms, (permission: StagePermission) =>
            stagePermissionsService.registerTo({
              roleId: permission.role,
              action: permission.action,
              toStage: stageId,
            })
          );
          allPermissionIds.push(...registered.flat().map((p: { id: number }) => p.id));
        }
      } else {
        allPermissionIds = (srcStage?.permissions ?? [])
          .map((p: { id: number }) => p.id)
          .filter(Boolean);
      }

      const stage = await strapi.db.query(STAGE_MODEL_UID).update({
        where: { id: stageId },
        data: {
          ...destStage,
          permissions: allPermissionIds,
        },
      });

      metrics.sendDidEditStage();

      return stage;
    },

    async delete(stage: any) {
      // Unregister all permissions related to this stage id
      await this.deleteStagePermissions([stage]);

      const deletedStage = await strapi.db.query(STAGE_MODEL_UID).delete({
        where: { id: stage.id },
      });

      metrics.sendDidDeleteStage();

      return deletedStage;
    },

    async deleteMany(stages: any) {
      await this.deleteStagePermissions(stages);

      return strapi.db.query(STAGE_MODEL_UID).deleteMany({
        where: { id: { $in: stages.map((s: any) => s.id) } },
      });
    },

    async deleteStagePermissions(stages: any) {
      const permissions = stages.flatMap((s: any) => s.permissions || []);
      await stagePermissionsService.unregister(permissions || []);
    },

    count({ workflowId }: any = {}) {
      const opts = {} as any;

      if (workflowId) {
        opts.where = {
          workflow: workflowId,
        };
      }

      return strapi.db.query(STAGE_MODEL_UID).count(opts);
    },

    async replaceStages(srcStages: any, destStages: any, contentTypesToMigrate = []) {
      const { created, updated, deleted } = getDiffBetweenStages(srcStages, destStages);

      assertAtLeastOneStageRemain(srcStages || [], { created, deleted });

      // Update stages and assign entity stages
      return strapi.db.transaction(async () => {
        // Create the new stages
        const createdStages = await this.createMany(created, { fields: ['id'] });
        // Put all the newly created stages ids
        const createdStagesIds = map(createdStages, 'id');

        // Update the workflow stages
        await async.map(updated, (destStage: any) => {
          const srcStage = srcStages.find((s: any) => s.id === destStage.id);

          return this.update(srcStage, destStage);
        });

        // Delete the stages that are not in the new stages list
        await async.map(deleted, async (stage: any) => {
          // Find the nearest stage in the workflow and newly created stages
          // that is not deleted, prioritizing the previous stages
          const nearestStage = findNearestMatchingStage(
            [...srcStages, ...createdStages],
            srcStages.findIndex((s: any) => s.id === stage.id),
            (targetStage: any) => {
              return !deleted.find((s: any) => s.id === targetStage.id);
            }
          );

          // Assign the new stage to entities that had the deleted stage
          // Wait for it: deleting the stage also deletes its links to the entities.
          // `strapi.db.transaction` reuses the current transaction.
          await async.map(contentTypesToMigrate, (contentTypeUID: any) =>
            this.updateEntitiesStage(contentTypeUID, {
              fromStageId: stage.id,
              toStageId: nearestStage.id,
            })
          );

          return this.delete(stage);
        });

        return destStages.map((stage: any) => ({
          ...stage,
          id: stage.id ?? createdStagesIds.shift(),
        }));
      });
    },

    /**
     * Update the stage of an entity
     */
    async updateEntity(
      entityToUpdate: {
        id: number | string;
        documentId: string;
        locale: string;
        updatedAt: string;
      },
      model: UID.ContentType,
      stageId: any
    ) {
      const stage = await this.findById(stageId);
      const { documentId, locale } = entityToUpdate;

      if (!stage) {
        throw new ApplicationError(`Selected stage does not exist`);
      }

      const entity = await strapi.documents(model).update({
        documentId,
        locale,
        // Stage doesn't have DP or i18n enabled, connecting it through the `id`
        // will be safer than relying on the `documentId` + `locale` + `status` transformation
        data: { [ENTITY_STAGE_ATTRIBUTE]: pick(stage, ['id']) },
        populate: [ENTITY_STAGE_ATTRIBUTE],
      });

      // Update the `updated_at` field of the entity, so that the `status` is not considered `Modified`
      // NOTE: `updatedAt` is a protected attribute that can not be modified directly from the query layer
      //        hence the query builder, which writes columns as given, is used here.
      await strapi.db
        .queryBuilder(model)
        .update({
          updated_at: new Date(entityToUpdate.updatedAt),
        })
        .where({ id: entityToUpdate.id })
        .execute();

      metrics.sendDidChangeEntryStage();

      return entity;
    },

    /**
     * Updates entity stages of a content type:
     *  - If fromStageId is undefined, all entities with an existing stage will be assigned the new stage
     *  - If fromStageId is null, all entities without a stage will be assigned the new stage
     *  - If fromStageId is a number, all entities with that stage will be assigned the new stage
     *
     * For performance reasons we use SQL queries on the join table directly.
     *
     * @param {string} contentTypeUID
     * @param {number | undefined | null} fromStageId
     * @param {number} toStageId
     * @returns
     */
    async updateEntitiesStage(contentTypeUID: any, { fromStageId, toStageId }: any) {
      const joinTable = getEntityStageJoinTable(contentTypeUID);

      // No entity can be linked to a stage
      if (joinTable === undefined) {
        return;
      }

      const { tableName } = strapi.db.metadata.get(contentTypeUID);
      const joinColumn = joinTable.joinColumn.name;
      const invJoinColumn = joinTable.inverseJoinColumn.name;

      return strapi.db.transaction(async ({ trx }) => {
        // Update all already existing links to the new stage
        if (fromStageId === undefined) {
          return strapi.db
            .queryBuilder(joinTable.name)
            .update({ [invJoinColumn]: toStageId })
            .transacting(trx)
            .execute();
        }

        const { raw } = strapi.db.queryBuilder(joinTable.name);
        const joinTableName = strapi.db.table(joinTable.name);

        const hasFromStage =
          fromStageId === null
            ? raw('?? is null', [`t2.${invJoinColumn}`])
            : raw('?? = ?', [`t2.${invJoinColumn}`, fromStageId]);

        // Insert rows for all entries of the content type that have the specified stage.
        // `strapi.db.execute` runs in the transaction of the current context.
        return strapi.db.execute(
          raw(
            'insert into ?? (??, ??) select ??, ? from ?? as ?? left join ?? as ?? on ?? = ?? where ?',
            [
              joinTableName,
              joinColumn,
              invJoinColumn,
              't1.id',
              toStageId,
              strapi.db.table(tableName),
              't1',
              joinTableName,
              't2',
              't1.id',
              `t2.${joinColumn}`,
              hasFromStage,
            ]
          )
        );
      });
    },

    /**
     * Deletes all entity stages of a content type
     * @param {string} contentTypeUID
     * @returns
     */
    async deleteAllEntitiesStage(contentTypeUID: any) {
      const joinTable = getEntityStageJoinTable(contentTypeUID);

      // No entity can be linked to a stage
      if (joinTable === undefined) {
        return;
      }

      // Delete all stage links for the content type
      return strapi.db.transaction(async ({ trx }) =>
        strapi.db.queryBuilder(joinTable.name).delete().transacting(trx).execute()
      );
    },
  };
};

const normalizeStageForDiff = (stage: {
  name?: string;
  color?: string;
  fromPermissions?: unknown[];
  toPermissions?: unknown[];
}) => ({
  ...pick(stage, ['name', 'color']),
  fromPermissions: stage.fromPermissions ?? [],
  toPermissions: stage.toPermissions ?? [],
});

/**
 * Compares two arrays of stages and returns an object indicating the differences.
 *
 * The function compares the `id` properties of each stage in `sourceStages` and `comparisonStages` to determine if the stage is present in both arrays.
 * If a stage with the same `id` is found in both arrays but the `name` property is different, the stage is considered updated.
 * If a stage with a particular `id` is only found in `comparisonStages`, it is considered created.
 * If a stage with a particular `id` is only found in `sourceStages`, it is considered deleted.
 *
 * @typedef {{id: Number, name: String, workflow: Number}} Stage
 * @typedef {{created: Stage[], updated: Stage[], deleted: Stage[]}} DiffStages
 *
 * The DiffStages object has three properties: `created`, `updated`, and `deleted`.
 * `created` is an array of stages that are in `comparisonStages` but not in `sourceStages`.
 * `updated` is an array of stages that have different names in `comparisonStages` and `sourceStages`.
 * `deleted` is an array of stages that are in `sourceStages` but not in `comparisonStages`.
 *
 * @param {Stage[]} sourceStages
 * @param {Stage[]} comparisonStages
 * @returns { DiffStages }
 */
function getDiffBetweenStages(sourceStages: any, comparisonStages: any) {
  const result = comparisonStages.reduce(
    // ...

    (acc: any, stageToCompare: any) => {
      const srcStage = sourceStages.find((stage: any) => stage.id === stageToCompare.id);

      if (!srcStage) {
        acc.created.push(stageToCompare);
      } else if (!isEqual(normalizeStageForDiff(srcStage), normalizeStageForDiff(stageToCompare))) {
        acc.updated.push(stageToCompare);
      }
      return acc;
    },
    { created: [], updated: [] }
  );

  result.deleted = sourceStages.filter(
    (srcStage: any) => !comparisonStages.some((cmpStage: any) => cmpStage.id === srcStage.id)
  );

  return result;
}

/**
 * Asserts that at least one stage remains in the workflow after applying deletions and additions.
 *
 * @param {Array} workflowStages - An array of stages in the current workflow.
 * @param {Object} diffStages - An object containing the stages to be deleted and created.
 * @param {Array} diffStages.deleted - An array of stages that are planned to be deleted from the workflow.
 * @param {Array} diffStages.created - An array of stages that are planned to be created in the workflow.
 *
 * @throws {ValidationError} If the number of remaining stages in the workflow after applying deletions and additions is less than 1.
 */
function assertAtLeastOneStageRemain(workflowStages: any, diffStages: any) {
  const remainingStagesCount =
    workflowStages.length - diffStages.deleted.length + diffStages.created.length;
  if (remainingStagesCount < 1) {
    throw new ValidationError(ERRORS.WORKFLOW_WITHOUT_STAGES);
  }
}

/**
 * Find the id of the nearest object in an array that matches a condition.
 * Used for searching for the nearest stage that is not deleted.
 * Starts by searching the elements before the index, then the remaining elements in the array.
 *
 * @param {Array} stages
 * @param {Number} startIndex the index to start searching from
 * @param {Function} condition must evaluate to true for the object to be considered a match
 * @returns {Object} stage
 */
function findNearestMatchingStage(stages: any, startIndex: any, condition: any) {
  // Start by searching the elements before the startIndex
  for (let i = startIndex; i >= 0; i -= 1) {
    if (condition(stages[i])) {
      return stages[i];
    }
  }

  // If no matching element is found before the startIndex,
  // search the remaining elements in the array
  const remainingArray = stages.slice(startIndex + 1);
  const nearestObject = remainingArray.find(condition);
  return nearestObject;
}
