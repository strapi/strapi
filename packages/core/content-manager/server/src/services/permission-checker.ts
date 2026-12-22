import { Ability, type MongoQuery } from '@casl/ability';
import { async, contentTypes, traverse } from '@strapi/utils';
import { isEmpty, isPlainObject } from 'lodash';

import type { Core, UID, Modules } from '@strapi/types';

import { getQueryPopulate } from './utils/populate';
import {
  createRelatedPermissions,
  type ReadRule,
  type ReadRules,
} from './utils/related-permissions';
import { sanitizeEntriesWithReadRules } from './utils/read-entries';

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
  ({ userAbility, model }: { userAbility: Ability; model: UID.ContentType }) => {
    const permissionsManager = strapi.service('admin::permission').createPermissionsManager({
      ability: userAbility,
      model,
    });

    const { actionProvider } = strapi.service('admin::permission');

    const toSubject = (entity?: Entity) => {
      return entity ? permissionsManager.toSubject(entity, model) : model;
    };

    const relatedPermissions = createRelatedPermissions({
      strapi,
      model,
      getReadRules: (uid) => createPermissionChecker(strapi)({ userAbility, model: uid }).readRules,
    });

    const can = (action: string, entity?: Entity, field?: string) => {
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
      return relatedPermissions.sanitizeRelations(
        permissionsManager.sanitizeOutput(data, { subject: toSubject(data), action })
      );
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
      const sanitizedQuery = permissionsManager.sanitizeQuery(query, { subject: model, action });

      // The read rules of the related content types only restrict the relation filters and sorts
      // of read queries: other actions don't grant access to the related entries
      if (action !== ACTIONS.read) {
        return sanitizedQuery;
      }

      return relatedPermissions.sanitizeRelationQuery(sanitizedQuery);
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

    const sanitizeFiltersWith = async (manager: typeof permissionsManager, filters: unknown) => {
      const sanitizedQuery = (await manager.sanitizeQuery(
        { filters },
        { subject: model, action: ACTIONS.read }
      )) as { filters?: unknown };

      return sanitizedQuery.filters;
    };

    /**
     * Permissions manager of a part of the user's read rules on the model, to sanitize queries
     * with the fields and build the conditions of these rules only.
     */
    const createRulesPermissionsManager = (
      rules: Array<{ fields?: string | string[]; conditions?: MongoQuery }>
    ) =>
      strapi.service('admin::permission').createPermissionsManager({
        ability: new Ability(
          rules.map(({ fields, conditions }) => ({
            action: ACTIONS.read,
            subject: model,
            fields,
            conditions,
          }))
        ),
        model,
      });

    /**
     * The locale codes of the application, when the model is localized.
     */
    const getLocaleCodes = async (): Promise<string[] | undefined> => {
      const contentTypes = strapi.plugin('i18n')?.service('content-types');
      const locales = strapi.plugin('i18n')?.service('locales');

      if (
        !contentTypes ||
        !locales ||
        !contentTypes.isLocalizedContentType(strapi.getModel(model))
      ) {
        return undefined;
      }

      const localeEntries: Array<{ code: string }> = await locales.find();

      return localeEntries.map(({ code }) => code);
    };

    /**
     * Removes from the conditions of a rule the locale scope that the i18n plugin adds to every
     * permission on a localized type (`{ locale: { $in: [...] } }`), when it lists every locale
     * of the application: it then applies to every entry. A scope on some locales only is kept,
     * so it is checked on each entry.
     */
    const removeFullLocaleScope = (
      conditions: MongoQuery | undefined,
      localeCodes: string[] | undefined
    ): MongoQuery | undefined => {
      if (!conditions || isEmpty(conditions) || !localeCodes) {
        return conditions;
      }

      const isFullLocaleScope = (clause: unknown) => {
        if (!isPlainObject(clause) || Object.keys(clause as object).length !== 1) {
          return false;
        }

        const { locale } = clause as { locale?: unknown };

        if (!isPlainObject(locale) || Object.keys(locale as object).length !== 1) {
          return false;
        }

        const scope = (locale as { $in?: unknown }).$in;

        return Array.isArray(scope) && localeCodes.every((code) => scope.includes(code));
      };

      if (isFullLocaleScope(conditions)) {
        return undefined;
      }

      const { $and: clauses, ...otherConditions } = conditions as { $and?: unknown };

      if (!Array.isArray(clauses) || !isEmpty(otherConditions)) {
        return conditions;
      }

      const remainingClauses = clauses.filter((clause) => !isFullLocaleScope(clause));

      return remainingClauses.length > 0 ? { $and: remainingClauses } : undefined;
    };

    type SplitReadRules = { unconditional?: typeof permissionsManager; rules: ReadRule[] };

    let splitReadRules: Promise<SplitReadRules | undefined> | undefined;

    /**
     * The user's read rules on the model, the rules without conditions grouped into one rule.
     * Returns undefined when the rules can't be applied one by one (e.g. "cannot" rules).
     */
    const loadSplitReadRules = async (): Promise<SplitReadRules | undefined> => {
      if (typeof userAbility.rulesFor !== 'function') {
        return undefined;
      }

      const rules = userAbility.rulesFor(ACTIONS.read, model);

      // Without a field, `rulesFor` leaves out the inverted rules on some fields
      if (userAbility.possibleRulesFor(ACTIONS.read, model).some((rule) => rule.inverted)) {
        return undefined;
      }

      const localeCodes = await getLocaleCodes();
      const scopedRules = rules.map((rule) => ({
        fields: rule.fields,
        conditions: removeFullLocaleScope(rule.conditions, localeCodes),
      }));

      const hasConditions = (rule: { conditions?: MongoQuery }) =>
        !!rule.conditions && !isEmpty(rule.conditions);
      const unconditionalRules = scopedRules.filter((rule) => !hasConditions(rule));
      const unconditional = unconditionalRules.length
        ? createRulesPermissionsManager(unconditionalRules.map(({ fields }) => ({ fields })))
        : undefined;

      const conditionalRules = scopedRules.filter(hasConditions).map(({ fields, conditions }) => {
        const manager = createRulesPermissionsManager([{ fields }]);

        return {
          sanitizeFilters: (filters: unknown) => sanitizeFiltersWith(manager, filters),
          conditions: createRulesPermissionsManager([{ conditions }]).getQuery(ACTIONS.read),
        };
      });

      return {
        unconditional,
        rules: [
          ...(unconditional
            ? [
                {
                  sanitizeFilters: (filters: unknown) =>
                    sanitizeFiltersWith(unconditional, filters),
                  conditions: undefined,
                },
              ]
            : []),
          ...conditionalRules,
        ],
      };
    };

    const getSplitReadRules = () => {
      splitReadRules ??= loadSplitReadRules();

      return splitReadRules;
    };

    // Read rules of the model, used for the relations to it from other models
    const readRules: ReadRules = {
      cannotRead: () => cannot(ACTIONS.read),
      async requiresEntity() {
        const split = await getSplitReadRules();

        // Rules that can't be split (e.g. "cannot" rules) are checked on each entry
        if (!split) {
          return true;
        }

        return split.rules.some((rule) => rule.conditions !== undefined);
      },
      async getConditionsQuery() {
        const conditions = permissionsManager.getQuery(ACTIONS.read);
        const schema = strapi.getModel(model);
        // Only the scalar attributes at the root of the conditions are selected, the others are
        // populated
        const select = new Set(['id']);

        await traverse.traverseQueryFilters(
          ({ attribute, path }) => {
            const name = path.attribute;

            if (
              attribute &&
              name &&
              !name.includes('.') &&
              contentTypes.isScalarAttribute(attribute)
            ) {
              select.add(name);
            }
          },
          { schema, getModel: strapi.getModel.bind(strapi) },
          conditions
        );

        return { select: [...select], populate: await getQueryPopulate(model, conditions) };
      },
      canRead: (conditionsEntity) => can(ACTIONS.read, conditionsEntity as Entity),
      sanitizeFields: (entry, conditionsEntity) =>
        permissionsManager.sanitizeOutput(entry, {
          subject: conditionsEntity ? toSubject(conditionsEntity as Entity) : model,
          action: ACTIONS.read,
        }),
      sanitizeFilters: (filters) => sanitizeFiltersWith(permissionsManager, filters),
      getRules: async () => (await getSplitReadRules())?.rules,
      async sanitizeSort(sort) {
        const unconditional = (await getSplitReadRules())?.unconditional;

        if (!unconditional) {
          return undefined;
        }

        const sanitizedQuery = (await unconditional.sanitizeQuery(
          { sort },
          { subject: model, action: ACTIONS.read }
        )) as { sort?: unknown };

        return sanitizedQuery.sort;
      },
    };

    /**
     * Sanitizes entries of the model loaded without the attributes the read conditions use (e.g.
     * related entries): only the rules matching an entry grant its fields, and an entry the user
     * can't read only keeps the fields identifying it.
     */
    const sanitizeReadEntries = (entries: Array<Record<string, unknown>>) =>
      sanitizeEntriesWithReadRules({ strapi, uid: model, readRules, entries });

    return {
      // Permission utils
      can, // check if you have the permission
      cannot, // check if you don't have the permission
      requiresEntity, // check if entity data is needed for permission evaluation
      // Sanitizers
      sanitizeOutput,
      sanitizeReadEntries,
      sanitizeQuery,
      sanitizeCreateInput,
      sanitizeUpdateInput,
      // Validators
      validateQuery,
      validateInput,
      // Queries Builder
      sanitizedQuery,
      readRules,
    };
  };

export default ({ strapi }: { strapi: Core.Strapi }) => ({
  create: createPermissionChecker(strapi),
});
