import type { UID } from '@strapi/types';

/**
 * Values from packages/core/review-workflows/server/src/constants/workflows, which the package
 * doesn't export.
 */
export const WORKFLOW_MODEL_UID: UID.ContentType = 'plugin::review-workflows.workflow';
export const STAGE_MODEL_UID: UID.ContentType = 'plugin::review-workflows.workflow-stage';
