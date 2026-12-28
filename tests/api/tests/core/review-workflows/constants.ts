import type { UID } from '@strapi/types';

/**
 * Values from packages/core/review-workflows/server/src/constants, which the package doesn't
 * export: the tests check them as the API sends them.
 */

export const WORKFLOW_MODEL_UID: UID.ContentType = 'plugin::review-workflows.workflow';
export const STAGE_MODEL_UID: UID.ContentType = 'plugin::review-workflows.workflow-stage';
export const STAGE_TRANSITION_UID = 'admin::review-workflows.stage.transition';
export const ENTITY_STAGE_ATTRIBUTE = 'strapi_stage';
export const ENTITY_ASSIGNEE_ATTRIBUTE = 'strapi_assignee';

/** Webhook event of a stage change. */
export const WORKFLOW_UPDATE_STAGE = 'review-workflows.updateEntryStage';

export const ERRORS = {
  WORKFLOWS_LIMIT:
    'You’ve reached the limit of workflows in your plan. Delete a workflow or contact Sales to enable more workflows.',
  STAGES_LIMIT:
    'You’ve reached the limit of stages for this workflow in your plan. Try deleting some stages or contact Sales to enable more stages.',
};
