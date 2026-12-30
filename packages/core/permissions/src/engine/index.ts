import _ from 'lodash';
import qs from 'qs';
import { Ability } from '@casl/ability';
import { providerFactory } from '@strapi/utils';

import {
  createEngineHooks,
  createWillRegisterContext,
  createBeforeEvaluateContext,
  createValidateContext,
} from './hooks';
import type {
  PermissionEngineHooks,
  HookName,
  TypedPermissionEngineHooks,
  TypedPermission,
  BeforeEvaluateContext,
  ValidateContext,
  WillRegisterCondition,
  WillRegisterContext,
} from './hooks';

import * as abilities from './abilities';
import { Permission } from '../domain/permission';
import type { ConditionRef } from '../domain/permission';
import type { PermissionRule } from '../types';

export { abilities };
// `PermissionEngineHooks` stays unexported here: a re-export changes how downstream declarations
// print the engine's `hooks` (`engine.PermissionEngineHooks` instead of the path to `engine/hooks`)
export type {
  HookName,
  TypedPermissionEngineHooks,
  TypedPermission,
  BeforeEvaluateContext,
  ValidateContext,
  WillRegisterCondition,
  WillRegisterContext,
};

/** Turn an ability's rules for an action and subject into Strapi query filters (admin RBAC, Content API) */
export { buildCaslQuery, buildStrapiQuery } from './query-builders';

type Provider = Omit<ReturnType<typeof providerFactory>, 'register'> & {
  register(...args: unknown[]): Promise<Provider> | Provider;
};

type ActionProvider = Provider;

/**
 * `get` receives each entry of a permission's `conditions` as it is: a name, or `{ name, params }`
 * for a provider that binds params (the Content API's). Admin's provider takes names only.
 * The engine never registers conditions, so what `register` resolves to is the provider's own
 */
type ConditionProvider = Omit<Provider, 'get' | 'register'> & {
  get(ref: ConditionRef): unknown;
  register(...args: unknown[]): unknown;
};

export interface Engine {
  hooks: PermissionEngineHooks;
  on(hook: HookName, handler: (...args: any[]) => any): Engine;
  generateAbility(permissions: Permission<ConditionRef>[], options?: object): Promise<Ability>;
  createRegisterFunction(
    can: (permission: PermissionRule) => unknown,
    options: Record<string, unknown>
  ): (permission: PermissionRule) => Promise<unknown>;
}

/**
 * The engine with typed hooks and handlers. {@link Engine}, what `new` returns, keeps untyped
 * handlers; a typed contract can declare this type instead.
 */
export type TypedEngine = Omit<Engine, 'hooks' | 'on' | 'generateAbility'> & {
  hooks: TypedPermissionEngineHooks;
  generateAbility(permissions: TypedPermission<ConditionRef>[], options?: object): Promise<Ability>;
  on<THook extends HookName>(
    hook: THook,
    handler: Parameters<TypedPermissionEngineHooks[THook]['register']>[0]
  ): TypedEngine;
};

export interface EngineParams {
  providers: { action: ActionProvider; condition: ConditionProvider };
  abilityBuilderFactory?(): abilities.CustomAbilityBuilder;
}

interface EvaluateParams {
  options: Record<string, unknown>;
  register: (permission: PermissionRule) => Promise<unknown>;
  permission: Permission<ConditionRef>;
}

interface Condition {
  name: string;
  handler(...params: unknown[]): boolean | object;
}

/**
 * Create a default state object for the engine
 */
const createEngineState = () => {
  const hooks = createEngineHooks();

  return { hooks };
};

const newEngine = (params: EngineParams): Engine => {
  const { providers, abilityBuilderFactory = abilities.caslAbilityBuilder } = params;

  const state = createEngineState();

  const runValidationHook = async (hook: HookName, context: unknown) =>
    state.hooks[hook].call(context);

  /**
   * Evaluate a permission using local and registered behaviors (using hooks).
   * Validate, format (add condition, etc...), evaluate (evaluate conditions) and register a permission
   */
  const evaluate = async (params: EvaluateParams) => {
    const { options, register } = params;

    const preFormatValidation = await runValidationHook(
      'before-format::validate.permission',
      createBeforeEvaluateContext(params.permission)
    );

    if (preFormatValidation === false) {
      return;
    }

    const permission = (await state.hooks['format.permission'].call(
      params.permission
    )) as Permission<ConditionRef>;

    const afterFormatValidation = await runValidationHook(
      'after-format::validate.permission',
      createValidateContext(permission)
    );

    if (afterFormatValidation === false) {
      return;
    }

    await state.hooks['before-evaluate.permission'].call(createBeforeEvaluateContext(permission));

    const {
      action: actionName,
      subject,
      properties,
      conditions = [],
      actionParameters = {},
    } = permission;

    let action = actionName;

    if (actionParameters && Object.keys(actionParameters).length > 0) {
      action = `${actionName}?${qs.stringify(actionParameters)}`;
    }

    if (conditions.length === 0) {
      return register({ action, subject, properties });
    }

    const resolveConditions = (refs: ConditionRef[]): (Condition | undefined)[] =>
      refs.map((ref) => providers.condition.get(ref) as Condition | undefined);

    const removeInvalidConditions = (conditions: (Condition | undefined)[]) =>
      conditions.filter(
        (condition): condition is Condition =>
          condition != null && typeof condition.handler === 'function'
      );

    const evaluateConditions = (conditions: Condition[]) => {
      return Promise.all(
        conditions.map(async (condition) => ({
          condition,
          result: await condition.handler(
            _.merge({}, options, { permission: _.cloneDeep(permission) })
          ),
        }))
      );
    };

    const removeInvalidResults = (results: Awaited<ReturnType<typeof evaluateConditions>>) =>
      results.filter(({ result }) => _.isBoolean(result) || _.isObject(result));

    const evaluatedConditions = await Promise.resolve(conditions)
      .then(resolveConditions)
      .then(removeInvalidConditions)
      .then(evaluateConditions)
      .then(removeInvalidResults);

    if (evaluatedConditions.every(({ result }) => result === false)) {
      return;
    }

    if (
      _.isEmpty(evaluatedConditions) ||
      evaluatedConditions.some(({ result }) => result === true)
    ) {
      return register({ action, subject, properties });
    }

    const results = evaluatedConditions
      .map(({ result }) => result)
      .filter((result) => _.isObject(result));

    if (_.isEmpty(results)) {
      return register({ action, subject, properties });
    }

    return register({
      action,
      subject,
      properties,
      condition: { $and: [{ $or: results }] },
    });
  };

  return {
    get hooks() {
      return state.hooks;
    },

    /**
     * Create a register function that wraps a `can` function
     * used to register a permission in the ability builder
     */
    createRegisterFunction(can, options: Record<string, unknown>) {
      return async (permission: PermissionRule) => {
        const hookContext = createWillRegisterContext({ options, permission });

        await state.hooks['before-register.permission'].call(hookContext);

        return can(permission);
      };
    },

    /**
     * Register a new handler for a given hook
     */
    on(hook, handler) {
      const validHooks = Object.keys(state.hooks);
      const isValidHook = validHooks.includes(hook);

      if (!isValidHook) {
        throw new Error(
          `Invalid hook supplied when trying to register an handler to the permission engine. Got "${hook}" but expected one of ${validHooks.join(
            ', '
          )}`
        );
      }

      state.hooks[hook].register(handler);

      return this;
    },

    /**
     * Generate an ability based on the instance's
     * ability builder and the given permissions
     */
    async generateAbility(permissions, options: Record<string, unknown> = {}) {
      const { can, build } = abilityBuilderFactory();

      for (const permission of permissions) {
        const register = this.createRegisterFunction(can, options);

        await evaluate({ permission, options, register });
      }

      return build();
    },
  };
};

export { newEngine as new };
