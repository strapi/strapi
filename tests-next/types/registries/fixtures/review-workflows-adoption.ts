// @program settings.d.ts
import { expectTypeOf } from 'expect-type';
import type { Core } from '@strapi/strapi';
import type {
  AssigneesService,
  Controllers,
  DocumentServiceMiddlewaresService,
  HomepageController,
  HomepageService,
  StagePermissionsService,
  StagesController,
  StagesService,
  ValidationService,
  WorkflowWeeklyMetricsService,
  WorkflowsService,
} from '@strapi/review-workflows/strapi-server';

declare const app: Core.Strapi;
declare const context: Parameters<Core.ControllerHandler>[0];
declare const next: Parameters<Core.ControllerHandler>[1];

// Review Workflows controllers only exist with the `review-workflows` feature. This program declares
// no license scope (see `licensed-*.ts`): they may be undefined.
app.plugin('review-workflows').controller('workflows')?.update(context, next);
app.controller('plugin::review-workflows.assignees')?.updateEntity(context, next);
const stages = app.plugin('review-workflows').controller('stages');
expectTypeOf(stages).branded.toEqualTypeOf<StagesController | undefined>();
const homepage = app.controller('plugin::review-workflows.homepage');
expectTypeOf(homepage).branded.toEqualTypeOf<HomepageController | undefined>();
// @ts-expect-error Registry controller actions do not accept misspelled names.
app.controller('plugin::review-workflows.workflows')?.updates(context, next);

({
  type: 'admin',
  routes: [{ method: 'GET', path: '/workflows/:workflow_id/stages', handler: 'stages.find' }],
}) satisfies Core.RouterInputFor<Controllers, 'plugin::review-workflows'>;
({
  type: 'admin',
  // @ts-expect-error Route actions are checked against the controller contracts.
  routes: [{ method: 'GET', path: '/workflows/:workflow_id/stages', handler: 'stages.findAll' }],
}) satisfies Core.RouterInputFor<Controllers, 'plugin::review-workflows'>;

// Review Workflows services only exist with the `review-workflows` feature: without a declared
// license scope, they may be undefined.
const validation = app.plugin('review-workflows').service('validation');
expectTypeOf(validation).branded.toEqualTypeOf<ValidationService | undefined>();
expectTypeOf(validation?.getLimits().numberOfWorkflows).branded.toEqualTypeOf<number | undefined>();
expectTypeOf(
  app.service('plugin::review-workflows.document-service-middlewares')
).branded.toEqualTypeOf<DocumentServiceMiddlewaresService | undefined>();
// @ts-expect-error Stages are checked against the service contract.
validation?.validateWorkflowStages('Draft');
expectTypeOf(app.service('plugin::review-workflows.workflow-weekly-metrics')).branded.toEqualTypeOf<
  WorkflowWeeklyMetricsService | undefined
>();
const schedule = app
  .plugin('review-workflows')
  .service('workflow-weekly-metrics')
  ?.ensureWeeklyStoredCronSchedule();
expectTypeOf(schedule).branded.toEqualTypeOf<Promise<string> | undefined>();
// @ts-expect-error Workflow IDs are checked against the service contract.
app.service('plugin::review-workflows.workflow-metrics')?.sendDidCreateWorkflow({ id: 1 }, false);
expectTypeOf(app.plugin('review-workflows').service('stage-permissions')).branded.toEqualTypeOf<
  StagePermissionsService | undefined
>();
expectTypeOf(app.service('plugin::review-workflows.assignees')).branded.toEqualTypeOf<
  AssigneesService | undefined
>();
expectTypeOf(app.service('plugin::review-workflows.homepage')).branded.toEqualTypeOf<
  HomepageService | undefined
>();
const canTransition = app
  .service('plugin::review-workflows.stage-permissions')
  ?.can('admin::review-workflows.stage.transition', undefined);
expectTypeOf(canTransition).branded.toEqualTypeOf<boolean | undefined>();
// @ts-expect-error Stage IDs are checked against the service contract.
app.plugin('review-workflows').service('stage-permissions')?.canTransitionToStage('2');
expectTypeOf(app.service('plugin::review-workflows.stages')).branded.toEqualTypeOf<
  StagesService | undefined
>();
const stageCount = app.plugin('review-workflows').service('stages')?.count({ workflowId: 1 });
expectTypeOf(stageCount).branded.toEqualTypeOf<Promise<number> | undefined>();
// @ts-expect-error Stage IDs are checked against the service contract.
app.service('plugin::review-workflows.stages')?.findById({ id: 1 });
expectTypeOf(app.service('plugin::review-workflows.workflows')).branded.toEqualTypeOf<
  WorkflowsService | undefined
>();
const assignedWorkflow = app
  .plugin('review-workflows')
  .service('workflows')
  ?.getAssignedWorkflow('api::article.article', { populate: 'stageRequiredToPublish' });
// Loose on purpose: the fixture checks the members it reads from the populated workflow.
expectTypeOf(assignedWorkflow).not.toBeAny();
expectTypeOf(assignedWorkflow).toExtend<
  | Promise<{ id: number; stageRequiredToPublish: { id: number; name: string } | null } | null>
  | undefined
>();
// @ts-expect-error Content type UIDs are checked against the service contract.
app.plugin('review-workflows').service('workflows')?.getAssignedWorkflow({});
