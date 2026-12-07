import type { Ability } from '@casl/ability';
import { async } from '@strapi/utils';
import { isEmpty } from 'lodash';

import type { Core, UID, Modules } from '@strapi/types';

import { isHiddenContentType } from '../utils';

export const ACTIONS = {
  read: 'plugin::content-manager.explorer.read',
  create: 'plugin::content-manager.explorer.create',
  update: 'plugin::content-manager.explorer.update',
  delete: 'plugin::content-manager.explorer.delete',
  publish: 'plugin::content-manager.explorer.publish',
  unpublish: 'plugin::content-manager.explorer.publish',
  discard: 'plugin::content-manager.explorer.update',
} as const;

type ActionName = keyof typeof ACTIONS;

const ACTION_NAMES = Object.keys(ACTIONS) as ActionName[];

type SanitizedQueryOptions = { action?: string } | string;

type Entity = Modules.EntityService.Result<UID.ContentType>;
type Query = {
  page?: string;
  pageSize?: string;
  sort?: string;
};

const createPermissionChecker =
  (strapi: Core.Strapi) =>
  ({
    userAbility,
    model,
    allowHidden = false,
  }: {
    userAbility: Ability;
    model: string;
    /** Skip the hidden content type refusal, to resolve the label of a relation target only. */
    allowHidden?: boolean;
  }) => {
    // Hidden content types are registered as explorer.read subjects so relations can resolve
    // their labels, but their documents stay unreachable through the Content Manager.
    const isHidden = !allowHidden && isHiddenContentType(strapi.getModel(model as UID.ContentType));

    const permissionsManager = strapi.service('admin::permission').createPermissionsManager({
      ability: userAbility,
      model,
    });

    const { actionProvider } = strapi.service('admin::permission');

    const toSubject = (entity?: Entity) => {
      return entity ? permissionsManager.toSubject(entity, model) : model;
    };

    const can = (action: string, entity?: Entity, field?: string) => {
      if (isHidden) {
        return false;
      }

      const subject = toSubject(entity);
      const aliases = actionProvider.unstable_aliases(action, model) as string[];

      return (
        // Test the original action to see if it passes
        userAbility.can(action, subject, field) ||
        // Else try every known alias if at least one of them succeed, then the user "can"
        aliases.some((alias) => userAbility.can(alias, subject, field))
      );
    };

    const cannot = (action: string, entity?: Entity, field?: string) => {
      if (isHidden) {
        return true;
      }

      const subject = toSubject(entity);
      const aliases = actionProvider.unstable_aliases(action, model) as string[];

      return (
        // Test both the original action
        userAbility.cannot(action, subject, field) &&
        // and every known alias, if all of them fail (cannot), then the user truly "cannot"
        aliases.every((alias) => userAbility.cannot(alias, subject, field))
      );
    };

    const sanitizeOutput = (data: Entity, { action = ACTIONS.read }: { action?: string } = {}) => {
      return permissionsManager.sanitizeOutput(data, { subject: toSubject(data), action });
    };

    const getRulesForAction = (action: string) => {
      if (typeof userAbility.rulesFor !== 'function') {
        return [];
      }

      const aliases = actionProvider.unstable_aliases(action, model) as string[];
      const actions = [action, ...aliases];

      return actions.flatMap((actionName) => userAbility.rulesFor(actionName, model));
    };

    // Tell callers if we need the full entity to check access
    const requiresEntity = (action: string) => {
      if (typeof userAbility.rulesFor !== 'function') {
        return true;
      }

      const rules = getRulesForAction(action);

      return rules.some((rule: any) => rule.conditions && !isEmpty(rule.conditions));
    };

    const sanitizeQuery = (query: Query, { action = ACTIONS.read }: { action?: string } = {}) => {
      return permissionsManager.sanitizeQuery(query, { subject: model, action });
    };

    const sanitizeInput = (action: string, data: any, entity?: Entity) => {
      return permissionsManager.sanitizeInput(data, {
        subject: entity ? toSubject(entity) : model,
        action,
      });
    };

    const validateQuery = (query: Query, { action = ACTIONS.read }: { action?: string } = {}) => {
      return permissionsManager.validateQuery(query, { subject: model, action });
    };

    const validateInput = (action: string, data: any, entity?: Entity) => {
      return permissionsManager.validateInput(data, {
        subject: entity ? toSubject(entity) : model,
        action,
      });
    };

    const sanitizeCreateInput = (data: any) => sanitizeInput(ACTIONS.create, data);
    const sanitizeUpdateInput = (entity: Entity) => (data: any) =>
      sanitizeInput(ACTIONS.update, data, entity);

    const buildPermissionQuery = (query: Query, action: string) => {
      return permissionsManager.addPermissionsQueryTo(query, action);
    };

    /**
     * Sanitizes the query with the rules of the action, then adds the action's permission
     * conditions to it. The action defaults to read.
     * The action can also be given as a plain string, the v4 signature
     * `sanitizedQuery(query, actionUID)`, which untyped plugin code may still use.
     */
    const sanitizedQueryForAction = (query: Query, options: SanitizedQueryOptions = {}) => {
      const action = typeof options === 'string' ? options : (options.action ?? ACTIONS.read);

      return async.pipe(
        (q: Query) => sanitizeQuery(q, { action }),
        (q: Query) => buildPermissionQuery(q, action)
      )(query);
    };

    // Sanitized queries shortcuts, e.g. `sanitizedQuery.update(query)`
    const sanitizedQueryShortcuts = Object.fromEntries(
      ACTION_NAMES.map((name) => [
        name,
        (query: Query) => sanitizedQueryForAction(query, { action: ACTIONS[name] }),
      ])
    ) as Record<ActionName, (query: Query) => ReturnType<typeof sanitizedQueryForAction>>;

    const sanitizedQuery = Object.assign(sanitizedQueryForAction, sanitizedQueryShortcuts);

    // Permission utils shortcuts
    Object.keys(ACTIONS).forEach((action) => {
      // @ts-expect-error TODO
      can[action] = (...args: any) => can(ACTIONS[action], ...args);
      // @ts-expect-error TODO
      cannot[action] = (...args: any) => cannot(ACTIONS[action], ...args);
      // @ts-expect-error TODO
      requiresEntity[action] = () => requiresEntity(ACTIONS[action]);
    });

    return {
      // Permission utils
      can, // check if you have the permission
      cannot, // check if you don't have the permission
      requiresEntity, // check if entity data is needed for permission evaluation
      // Sanitizers
      sanitizeOutput,
      sanitizeQuery,
      sanitizeCreateInput,
      sanitizeUpdateInput,
      // Validators
      validateQuery,
      validateInput,
      // Queries Builder
      sanitizedQuery,
    };
  };

export default ({ strapi }: { strapi: Core.Strapi }) => ({
  create: createPermissionChecker(strapi),
});
