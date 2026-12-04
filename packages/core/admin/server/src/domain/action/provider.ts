import { providerFactory, hooks, errors } from '@strapi/utils';
import type { Core } from '@strapi/types';
import { validateRegisterProviderAction } from '../../validation/action-provider';

import domain from './index';
import type { Action, CreateActionPayload } from './index';
import type { Permission } from '../../../../shared/contracts/shared';

type Options = Parameters<typeof providerFactory>['0'];

const { ApplicationError } = errors;

/**
 * What `appliesPropertyToSubject` handlers receive (`appliesToProperty`). The hook runs only for a
 * subject, so it is never empty. A handler resolving to `false` rejects the property.
 */
type AppliesPropertyToSubjectContext = {
  property: string;
  action: Action;
  subject: NonNullable<Permission['subject']>;
};

/**
 * The `appliesPropertyToSubject` hook: with strict types, its handlers receive
 * {@link AppliesPropertyToSubjectContext}. Exported so the declaration emitter keeps the strict
 * types branch where the provider's type is inlined (`services/permission.ts`).
 */
export type AppliesPropertyToSubjectHook = ReturnType<
  typeof hooks.createAsyncParallelHook<
    Core.IsStrict extends true
      ? (context: AppliesPropertyToSubjectContext) => unknown
      : hooks.Handler
  >
>;

/**
 * Creates a new instance of an action provider
 */
const createActionProvider = (options?: Options) => {
  const provider = providerFactory<Action>(options);
  const throwOnDuplicates = options?.throwOnDuplicates ?? true;
  const actionHooks: { appliesPropertyToSubject: AppliesPropertyToSubjectHook } = {
    appliesPropertyToSubject: hooks.createAsyncParallelHook(),
  };

  // Set once the admin cleaned the stored permissions against the registered actions
  let isLocked = false;

  const assertCanRegister = () => {
    if (strapi.isLoaded === true) {
      throw new Error(
        `You can't register new actions after Strapi has loaded. Register actions in a register or bootstrap function.`
      );
    }

    if (isLocked === true) {
      throw new Error(
        `You can't register new actions once the admin cleaned the stored permissions. Register actions in a register or bootstrap function.`
      );
    }
  };

  return {
    ...provider,

    hooks: {
      ...provider.hooks,
      ...actionHooks,
    },

    async register(actionAttributes: CreateActionPayload) {
      assertCanRegister();

      validateRegisterProviderAction([actionAttributes]);

      const action = domain.create(actionAttributes);

      return provider.register(action.actionId, action);
    },

    /**
     * Prevents new registrations. The admin calls it before it deletes the stored permissions
     * whose action is not registered, so an action registered later can't lose its permissions.
     */
    lock() {
      isLocked = true;
    },

    async clear() {
      isLocked = false;

      return provider.clear();
    },

    async registerMany(actionsAttributes: CreateActionPayload[]) {
      assertCanRegister();

      validateRegisterProviderAction(actionsAttributes);

      const actions = actionsAttributes.map((attributes) => domain.create(attributes));

      // Reject duplicates (within the batch or already registered) before registering anything
      const actionIds = new Set<string>();
      for (const { actionId } of actions) {
        const isDuplicate = actionIds.has(actionId) === true || provider.has(actionId) === true;

        if (throwOnDuplicates === true && isDuplicate === true) {
          throw new Error(`Duplicated item key: ${actionId}`);
        }

        actionIds.add(actionId);
      }

      for (const action of actions) {
        await provider.register(action.actionId, action);
      }

      return this;
    },

    async appliesToProperty(property: string, actionId: string, subject: Permission['subject']) {
      const action = provider.get(actionId) as Action | undefined;
      if (!action) {
        throw new ApplicationError(`No action found with id "${actionId}"`);
      }

      const appliesToAction = domain.appliesToProperty(property, action);

      // If the property isn't valid for this action, ignore the rest of the checks
      if (!appliesToAction) {
        return false;
      }

      // If the property is valid for this action and there isn't any subject
      if (!subject) {
        return true;
      }

      // If the property is valid for this action and the subject is not handled by the action
      if (!domain.appliesToSubject(subject, action)) {
        return false;
      }

      const results = await actionHooks.appliesPropertyToSubject.call({
        property,
        action,
        subject,
      });

      return results.every((result) => result !== false);
    },

    /**
     * @experimental
     */
    unstable_aliases(actionId: string, subject?: string | null): string[] {
      const isRegistered = this.has(actionId);

      if (!isRegistered) {
        return [];
      }

      return this.values()
        .filter((action) =>
          action.aliases?.some((alias) => {
            // Only look at alias with the correct actionId
            if (alias.actionId !== actionId) {
              return false;
            }

            // If the alias don't have a list of required subjects, keep it
            if (!Array.isArray(alias.subjects)) {
              return true;
            }

            // If the alias require specific subjects but none is provided, skip it
            if (!subject) {
              return false;
            }

            // Else, make sure the given subject is allowed
            return alias.subjects.includes(subject);
          })
        )
        .map((action) => action.actionId);
    },
  };
};

export default createActionProvider;
