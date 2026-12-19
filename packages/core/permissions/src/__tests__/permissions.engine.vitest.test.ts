import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import _ from 'lodash';
import { subject } from '@casl/ability';
import { providerFactory } from '@strapi/utils';
import * as permissions from '../index';
import type { HookName } from '../engine/hooks';
import type { Permission } from '../domain/permission';

interface EngineHook {
  name: HookName;
  fn: (permission: Permission) => unknown;
}

describe('Permissions Engine', () => {
  const allowedCondition = 'plugin::test.isAuthor';
  const deniedCondition = 'plugin::test.isAdmin';

  const conditions = [
    {
      name: 'plugin::test.isAuthor',
      category: 'default',
      async handler() {
        // eslint-disable-next-line no-promise-executor-return
        return new Promise((resolve) => resolve(true));
      },
    },
    {
      name: 'plugin::test.isAdmin',
      category: 'default',
      async handler() {
        // eslint-disable-next-line no-promise-executor-return
        return new Promise((resolve) => resolve(false));
      },
    },
    {
      name: 'hasId125',
      category: 'default',
      async handler() {
        return { id: 125 };
      },
    },
    {
      name: 'hasId200',
      category: 'default',
      async handler() {
        return { id: 200 };
      },
    },
    {
      name: 'unsupportedOperator',
      category: 'default',
      async handler() {
        return { title: { $startsWith: 'Test' } };
      },
    },
  ];

  const providers = {
    action: providerFactory(),
    condition: providerFactory(),
  };

  Object.assign(providers.condition, {
    get(condition) {
      const c = conditions.find((c) => c.name === condition);
      if (c) return c;
      return {
        async handler() {
          return true;
        },
      };
    },
  });

  /**
   * Create an engine hook function that rejects a specific action
   *
   */
  const generateInvalidateActionHook = (action: string) => {
    return (params) => {
      if (params.permission.action === action) {
        return false;
      }
    };
  };

  /**
   * build an engine and add all given hooks
   */
  const buildEngineWithHooks = (params = { providers }, engineHooks: EngineHook[] = []) => {
    const engine = permissions.engine.new(params);
    engineHooks.forEach(({ name, fn }) => {
      engine.on(name, fn);
    });
    return engine;
  };

  /**
   * build an engine, add all given hooks, and generate an ability
   */
  const buildEngineWithAbility = async ({
    permissions,
    engineProviders = providers,
    engineHooks = [],
    abilityOptions = {},
  }: {
    permissions: Permission[];
    engineHooks?: EngineHook[];
    engineProviders?: { action: any; condition: any };
    abilityOptions?: Record<string, unknown>;
  }) => {
    const registerFunctions: Mock[] = [];
    const engine = buildEngineWithHooks({ providers: engineProviders }, engineHooks);
    const engineCrf = engine.createRegisterFunction;
    const createRegisterFunction = vi
      .spyOn(engine, 'createRegisterFunction')
      .mockImplementation((can, options) => {
        const registerFunction = vi.fn(engineCrf(can, options));
        registerFunctions.push(registerFunction);
        return registerFunction;
      });

    const ability = await engine.generateAbility(permissions, abilityOptions);
    return {
      engine,
      ability,
      createRegisterFunction,
      registerFunctions,
    };
  };

  /**
   * build an ability from a single condition whose handler returns `query`,
   * so operator-matching behaviour can be tested without a static fixture.
   */
  const abilityForQuery = async (query: unknown) => {
    const condition = providerFactory();
    await condition.register('test.dynamicCondition', {
      name: 'test.dynamicCondition',
      async handler() {
        return query;
      },
    });

    const permissions: Permission[] = [
      { action: 'read', subject: 'article', conditions: ['test.dynamicCondition'] },
    ];

    const { ability } = await buildEngineWithAbility({
      permissions,
      engineProviders: { action: providerFactory(), condition },
    });

    return ability;
  };

  /**
   * map an array of permissions to expected ability object fields
   *
   * @param {permissions} permissions
   *
   * @return {{
   *   action: string,
   *   subject: string | object,
   *   fields: [string]
   * }}
   */
  const expectedAbilityRules = (permissions) => {
    return permissions.map((permission) => {
      const rules = _.omit(permission, ['properties', 'conditions']);

      if (permission.properties && permission.properties.fields) {
        rules.fields = permission.properties.fields;
      }
      if (!permission.subject) {
        rules.subject = 'all';
      }

      return rules;
    });
  };

  beforeEach(async () => {
    global.strapi = {
      isLoaded: false,
    };
  });

  it('registers action without subject', async () => {
    const permissions = [{ action: 'read' }, { action: 'write' }];
    const { ability, registerFunctions, createRegisterFunction } = await buildEngineWithAbility({
      permissions,
    });

    expect(ability.can('read', 'all')).toBeTruthy();
    expect(ability.can('i_dont_exist', 'all')).toBeFalsy();

    expect(createRegisterFunction).toBeCalledTimes(2);
    expect(registerFunctions[0]).toBeCalledWith(permissions[0]);
    expect(registerFunctions[1]).toBeCalledWith(permissions[1]);
  });

  it(`registers action without subject with subject 'all'`, async () => {
    const permissions = [
      { action: 'read', subject: null },
      { action: 'read', subject: undefined },
    ];
    const { ability, registerFunctions, createRegisterFunction } = await buildEngineWithAbility({
      permissions,
    });

    expect(ability.can('read', 'all')).toBeTruthy();

    expect(createRegisterFunction).toBeCalledTimes(2);
    expect(registerFunctions[0]).toBeCalledWith(permissions[0]);
    expect(registerFunctions[1]).toBeCalledWith(permissions[1]);

    expect(ability.rules).toMatchObject(expectedAbilityRules(permissions));
  });

  it('registers action with subject string', async () => {
    const permissions = [{ action: 'read', subject: 'article' }];
    const { ability, registerFunctions } = await buildEngineWithAbility({ permissions });
    expect(ability.can('read', 'article')).toBeTruthy();
    expect(ability.can('read', subject('article', { id: 123 }))).toBeTruthy();
    expect(registerFunctions[0]).toBeCalledWith(permissions[0]);
  });

  it('registers action with subject object', async () => {
    const permissions = [
      {
        action: 'read',
        subject: 'article',
        properties: { fields: ['**'] },
        conditions: ['hasId125'],
      },
    ];

    const { ability, registerFunctions } = await buildEngineWithAbility({
      permissions,
    });

    expect(ability.can('read', 'article')).toBeTruthy();
    expect(ability.can('read', 'article', 'name')).toBeTruthy();
    expect(ability.can('read', subject('article', { id: 123 }))).toBeFalsy();
    expect(ability.can('read', subject('article', { id: 125 }))).toBeTruthy();
    expect(ability.can('read', subject('user', { id: 125 }))).toBeFalsy();

    expect(registerFunctions[0]).toBeCalledWith({
      ..._.omit(permissions[0], ['conditions']),
      condition: {
        $and: [
          {
            $or: [
              {
                id: 125,
              },
            ],
          },
        ],
      },
    });
  });

  it('registers action with subject and properties', async () => {
    const permissions = [{ action: 'read', subject: 'article', properties: { fields: ['title'] } }];
    const { ability, registerFunctions } = await buildEngineWithAbility({ permissions });
    expect(ability.can('read', 'all')).toBeFalsy();
    expect(ability.can('read', 'user')).toBeFalsy();
    expect(ability.can('read', 'article')).toBeTruthy();
    expect(ability.can('read', 'article', 'title')).toBeTruthy();
    expect(ability.can('read', 'article', 'title.nested')).toBeFalsy();
    expect(ability.can('read', 'article', 'name')).toBeFalsy();

    expect(registerFunctions[0]).toBeCalledWith(permissions[0]);
  });

  it('throws on empty fields array', async () => {
    const permissions = [{ action: 'read', subject: 'article', properties: { fields: [] } }];
    await expect(buildEngineWithAbility({ permissions })).rejects.toThrow(
      // from casl/ability
      '`rawRule.fields` cannot be an empty array. https://bit.ly/390miLa'
    );
  });

  it('handles nested properties correctly', async () => {
    const permissions = [
      { action: 'read', subject: 'article', properties: { fields: ['**'] } },
      { action: 'post', subject: 'article', properties: { fields: ['*'] } },
    ];
    const { ability, registerFunctions } = await buildEngineWithAbility({ permissions });

    expect(ability.rules).toMatchObject(expectedAbilityRules(permissions));

    expect(ability.can('read', 'all')).toBeFalsy();
    expect(ability.can('read', 'user')).toBeFalsy();
    expect(ability.can('read', 'article')).toBeTruthy();
    expect(ability.can('read', 'article', 'title')).toBeTruthy();
    expect(ability.can('read', 'article', 'title.nested')).toBeTruthy();
    expect(ability.can('read', 'article', 'name')).toBeTruthy();
    expect(ability.can('read', 'article', 'name.nested')).toBeTruthy();

    expect(ability.can('post', 'article', 'title')).toBeTruthy();
    expect(ability.can('post', 'article', 'title.nested')).toBeFalsy();
    expect(ability.can('post', 'article', 'name')).toBeTruthy();
    expect(ability.can('post', 'article', 'name.nested')).toBeFalsy();

    expect(registerFunctions[0]).toBeCalledWith(permissions[0]);
    expect(registerFunctions[1]).toBeCalledWith(permissions[1]);
  });

  it(`doesn't register action when conditions not met`, async () => {
    const permissions = [
      {
        action: 'read',
        subject: 'article',
        properties: { fields: ['title'] },
        conditions: [deniedCondition],
      },
    ];
    const expectedPermissions = [];

    const { ability, registerFunctions, createRegisterFunction } = await buildEngineWithAbility({
      permissions,
    });

    expect(ability.rules).toMatchObject(expectedAbilityRules(expectedPermissions));

    expect(ability.can('read', 'all')).toBeFalsy();
    expect(ability.can('read', 'user')).toBeFalsy();
    expect(ability.can('read', 'article', 'name')).toBeFalsy();

    expect(ability.can('read', 'article')).toBeFalsy();
    expect(ability.can('read', 'article', 'title')).toBeFalsy();

    expect(createRegisterFunction).toBeCalledTimes(1);
    expect(registerFunctions[0]).toBeCalledTimes(0);
  });

  it('registers an action when conditions are met', async () => {
    const permissions = [
      {
        action: 'read',
        subject: 'article',
        properties: { fields: ['title'] },
        conditions: [allowedCondition],
      },
    ];
    const { ability, registerFunctions, createRegisterFunction } = await buildEngineWithAbility({
      permissions,
    });

    expect(ability.rules).toMatchObject(expectedAbilityRules(permissions));

    expect(ability.can('read', 'all')).toBeFalsy();
    expect(ability.can('read', 'user')).toBeFalsy();
    expect(ability.can('read', 'article', 'name')).toBeFalsy();

    expect(ability.can('read', 'article')).toBeTruthy();
    expect(ability.can('read', 'article', 'title')).toBeTruthy();

    expect(createRegisterFunction).toBeCalledTimes(1);
    expect(registerFunctions[0]).toBeCalledWith(_.omit(permissions[0], ['conditions']));
  });

  it('shows correct error messages on unsupported operators', async () => {
    const permissions: Permission[] = [
      {
        action: 'read',
        subject: 'article',
        conditions: ['unsupportedOperator'],
      },
    ];

    const { ability } = await buildEngineWithAbility({ permissions });

    // sift only matches a concrete entity, so the throw fires here (write path).
    expect(() => ability.can('read', subject('article', { title: 'Testing' }))).toThrow(
      /unsupported operator "\$startsWith"/i
    );
  });

  // Structural operators carry sub-queries, so the guard must keep validating inside
  // every one of them — not just the example that happened to ship first.
  it.each([
    ['$or', { $or: [{ title: { $startsWith: 'x' } }] }],
    ['$and', { $and: [{ title: { $startsWith: 'x' } }] }],
    ['$elemMatch', { tags: { $elemMatch: { title: { $startsWith: 'x' } } } }],
  ] as const)('rejects an unsupported operator nested inside %s', async (_op, query) => {
    const ability = await abilityForQuery(query);

    expect(() =>
      ability.can('read', subject('article', { title: 'x', tags: [{ title: 'x' }] }))
    ).toThrow(/unsupported operator "\$startsWith"/i);
  });

  // Value operators compare their operand as literal data, so a `$`-prefixed key sitting
  // inside one is data, never an operator — the guard must leave every such operand alone.
  it.each(['$eq', '$ne'] as const)('preserves a literal object operand under %s', async (op) => {
    const ability = await abilityForQuery({ metadata: { [op]: { $custom: true } } });

    expect(() =>
      ability.can('read', subject('article', { metadata: { $custom: true } }))
    ).not.toThrow();
  });

  it('preserves object-literal equality carrying $-prefixed data keys', async () => {
    const ability = await abilityForQuery({ meta: { flags: { $custom: 1 } } });

    expect(() =>
      ability.can('read', subject('article', { meta: { flags: { $custom: 1 } } }))
    ).not.toThrow();
    expect(ability.can('read', subject('article', { meta: { flags: { $custom: 1 } } }))).toBe(true);
    expect(ability.can('read', subject('article', { meta: { flags: { $custom: 2 } } }))).toBe(
      false
    );
  });

  // The error must name the operator and list the supported set, so it is actionable.
  it('names the offending operator and lists the supported set in the error', async () => {
    const ability = await abilityForQuery({ title: { $startsWith: 'X' } });

    expect(() => ability.can('read', subject('article', { title: 'X' }))).toThrow(
      /unsupported operator "\$startsWith"/i
    );
    expect(() => ability.can('read', subject('article', { title: 'X' }))).toThrow(
      /\$or, \$and, \$eq[\s\S]*\$elemMatch/
    );
  });

  it('accepts every operator on the supported whitelist', async () => {
    const ability = await abilityForQuery({
      $and: [
        { $or: [{ id: { $eq: 1 } }, { id: { $ne: 2 } }] },
        { id: { $in: [1] } },
        { id: { $nin: [9] } },
        { views: { $lt: 10 } },
        { views: { $lte: 10 } },
        { views: { $gt: 0 } },
        { views: { $gte: 0 } },
        { title: { $exists: true } },
        { tags: { $elemMatch: { name: { $eq: 'x' } } } },
      ],
    });

    // A typo dropping an operator from `allowedOperations` would make the guard throw here.
    expect(() =>
      ability.can(
        'read',
        subject('article', { id: 1, views: 5, title: 'X', tags: [{ name: 'x' }] })
      )
    ).not.toThrow();
  });

  // `$exists` must treat null/undefined as absent, matching the SQL `$exists -> $notNull` mapping
  // used for list queries, so single reads and lists agree.
  describe('$exists treats null and undefined as absent', () => {
    const present = { price: 5 };
    const nullField = { price: null };
    const missingField = {};

    it.each([
      ['plain', (value: boolean) => ({ price: { $exists: value } })],
      ['inside $and', (value: boolean) => ({ $and: [{ price: { $exists: value } }] })],
      ['inside $or', (value: boolean) => ({ $or: [{ price: { $exists: value } }] })],
    ])('%s', async (_, buildQuery) => {
      const existsTrue = await abilityForQuery(buildQuery(true));
      const existsFalse = await abilityForQuery(buildQuery(false));

      expect(existsTrue.can('read', subject('article', present))).toBe(true);
      expect(existsTrue.can('read', subject('article', nullField))).toBe(false);
      expect(existsTrue.can('read', subject('article', missingField))).toBe(false);

      expect(existsFalse.can('read', subject('article', present))).toBe(false);
      expect(existsFalse.can('read', subject('article', nullField))).toBe(true);
      expect(existsFalse.can('read', subject('article', missingField))).toBe(true);
    });

    it('inside $elemMatch', async () => {
      const existsTrue = await abilityForQuery({
        items: { $elemMatch: { price: { $exists: true } } },
      });
      const existsFalse = await abilityForQuery({
        items: { $elemMatch: { price: { $exists: false } } },
      });

      expect(existsTrue.can('read', subject('article', { items: [present] }))).toBe(true);
      expect(existsTrue.can('read', subject('article', { items: [nullField] }))).toBe(false);
      expect(existsTrue.can('read', subject('article', { items: [missingField] }))).toBe(false);

      expect(existsFalse.can('read', subject('article', { items: [present] }))).toBe(false);
      expect(existsFalse.can('read', subject('article', { items: [nullField] }))).toBe(true);
      expect(existsFalse.can('read', subject('article', { items: [missingField] }))).toBe(true);
    });

    // An array is one value: a null element must not make the field count as absent. This matches
    // the list for a JSON field. For a relation, component or media collection the list counts an
    // empty one as absent (LEFT JOIN), so `[]` still disagrees there, as it did before.
    it('judges a JSON array value as a whole, not by its elements', async () => {
      const existsTrue = await abilityForQuery({ tags: { $exists: true } });
      const existsFalse = await abilityForQuery({ tags: { $exists: false } });

      for (const tags of [[1, null], [null], []]) {
        expect(existsTrue.can('read', subject('article', { tags }))).toBe(true);
        expect(existsFalse.can('read', subject('article', { tags }))).toBe(false);
      }
    });

    it('still resolves an explicit array index path', async () => {
      const firstExists = await abilityForQuery({ 'tags.0': { $exists: true } });
      const secondAbsent = await abilityForQuery({ 'tags.1': { $exists: false } });

      expect(firstExists.can('read', subject('article', { tags: [1] }))).toBe(true);
      expect(firstExists.can('read', subject('article', { tags: [] }))).toBe(false);
      expect(secondAbsent.can('read', subject('article', { tags: [1, null] }))).toBe(true);
      expect(secondAbsent.can('read', subject('article', { tags: [1, 2] }))).toBe(false);
    });

    // Lists LEFT JOIN a relation, component or media collection, so a nested path through it
    // matches "any element", and an empty collection gives one row where the nested field is NULL.
    // The API test `permissions-conditions-exists` checks this against the list for a repeatable
    // component.
    describe('a nested path through a relation, component or media collection', () => {
      const can = async (exists: boolean, entity: object) => {
        const ability = await abilityForQuery({ 'items.price': { $exists: exists } });

        return ability.can('read', subject('article', entity));
      };

      it('counts the field as absent in an empty collection', async () => {
        expect(await can(false, { items: [] })).toBe(true);
        expect(await can(true, { items: [] })).toBe(false);
      });

      it('counts the field as present when every element has it', async () => {
        const entity = { items: [{ price: 1 }, { price: 2 }] };

        expect(await can(false, entity)).toBe(false);
        expect(await can(true, entity)).toBe(true);
      });

      it('matches when any element lacks the field', async () => {
        expect(await can(false, { items: [{ price: 1 }, { price: null }] })).toBe(true);
        expect(await can(true, { items: [{ price: null }] })).toBe(false);
      });

      it('counts the field as absent under a null relation', async () => {
        const ability = await abilityForQuery({ 'author.name': { $exists: false } });

        expect(ability.can('read', subject('article', { author: null }))).toBe(true);
      });
    });

    it('judges each element of a scalar array inside $elemMatch', async () => {
      const ability = await abilityForQuery({ tags: { $elemMatch: { $exists: true } } });

      expect(ability.can('read', subject('article', { tags: [1, 2] }))).toBe(true);
    });

    // An element is present because its index is, as sift and `develop` judge it: a null element
    // must not count as absent.
    it('counts a null element as present inside $elemMatch', async () => {
      const existsTrue = await abilityForQuery({ tags: { $elemMatch: { $exists: true } } });
      const existsFalse = await abilityForQuery({ tags: { $elemMatch: { $exists: false } } });

      expect(existsTrue.can('read', subject('article', { tags: [null] }))).toBe(true);
      expect(existsFalse.can('read', subject('article', { tags: [1, null] }))).toBe(false);
    });

    // Lists read the flag through `toNullOperand` (@strapi/database), so `'false'` is false.
    describe('reads the flag the way list queries do', () => {
      const can = async (flag: unknown, entity: object) => {
        const ability = await abilityForQuery({ price: { $exists: flag } });

        return ability.can('read', subject('article', entity));
      };

      it.each([false, 'false', 'FALSE', 'f', '0', 0, null, undefined])(
        'reads %j as false',
        async (flag) => {
          expect(await can(flag, present)).toBe(false);
          expect(await can(flag, nullField)).toBe(true);
        }
      );

      it.each([true, 'true', 'TRUE', 't', '1', 1])('reads %j as true', async (flag) => {
        expect(await can(flag, present)).toBe(true);
        expect(await can(flag, nullField)).toBe(false);
      });

      // Rows wrapped in arrays so `[]` is passed as the flag, not read as an empty row.
      it.each([['maybe'], [2], [{}], [[]]])('never matches on %j', async (flag) => {
        expect(await can(flag, present)).toBe(false);
        expect(await can(flag, nullField)).toBe(false);
      });

      // All of a permission's conditions share one rule: an invalid flag must not stop the
      // other conditions from granting.
      it('lets sibling conditions still grant when one flag is invalid', async () => {
        const ability = await abilityForQuery({
          $and: [{ $or: [{ price: { $exists: 'yes' } }, { createdBy: 1 }] }],
        });

        expect(ability.can('read', subject('article', { createdBy: 1 }))).toBe(true);
        expect(ability.can('read', subject('article', { createdBy: 2, price: 5 }))).toBe(false);
      });
    });
  });

  it('skips an unregistered condition and denies access instead of throwing', async () => {
    const permissions = [
      {
        action: 'read',
        subject: 'article',
        properties: { fields: ['title'] },
        conditions: ['plugin::test.doesNotExist'],
      },
    ];
    const engineProviders = {
      action: providerFactory(),
      condition: providerFactory(),
    };

    const { ability } = await buildEngineWithAbility({ permissions, engineProviders });

    expect(ability.can('read', 'article')).toBeFalsy();
    expect(ability.can('read', 'article', 'title')).toBeFalsy();
  });

  it('skips an unregistered condition but still grants via a valid one in the same permission', async () => {
    const permissions = [
      {
        action: 'read',
        subject: 'article',
        properties: { fields: ['title'] },
        conditions: [allowedCondition, 'plugin::test.doesNotExist'],
      },
    ];

    const conditionProvider = providerFactory();
    await conditionProvider.register(
      allowedCondition,
      conditions.find((c) => c.name === allowedCondition)!
    );

    const engineProviders = {
      action: providerFactory(),
      condition: conditionProvider,
    };

    const { ability } = await buildEngineWithAbility({ permissions, engineProviders });

    expect(ability.can('read', 'article', 'title')).toBeTruthy();
    expect(ability.can('read', 'article', 'name')).toBeFalsy();
  });

  it('skips a condition whose handler is not a function and denies access instead of throwing', async () => {
    const permissions = [
      {
        action: 'read',
        subject: 'article',
        properties: { fields: ['title'] },
        conditions: [allowedCondition, 'plugin::test.malformedHandler'],
      },
    ];

    const conditionProvider = providerFactory();
    await conditionProvider.register('plugin::test.malformedHandler', {
      name: 'plugin::test.malformedHandler',
      handler: 'not a function',
    });

    const engineProviders = {
      action: providerFactory(),
      condition: conditionProvider,
    };

    const { ability } = await buildEngineWithAbility({ permissions, engineProviders });

    expect(ability.can('read', 'article', 'title')).toBeFalsy();
  });

  describe('hooks', () => {
    describe('format.permission', () => {
      it('modifies permissions correctly', async () => {
        const permissions = [{ action: 'read', subject: 'article' }];
        const newPermissions = [{ action: 'view', subject: 'article' }];
        const { ability, registerFunctions } = await buildEngineWithAbility({
          permissions,
          engineHooks: [
            {
              name: 'format.permission',
              fn() {
                return newPermissions[0];
              },
            },
          ],
        });

        expect(ability.rules).toMatchObject(expectedAbilityRules(newPermissions));

        expect(ability.can('read', 'all')).toBeFalsy();
        expect(ability.can('read', 'all')).toBeFalsy();
        expect(ability.can('view', 'article')).toBeTruthy();
        expect(registerFunctions[0]).toBeCalledWith(newPermissions[0]);
      });
    });

    describe('before-format::validate.permission', () => {
      it('before-format::validate.permission can prevent action register', async () => {
        const permissions = [{ action: 'read', subject: 'article' }];
        const newPermissions = [];
        const { ability, registerFunctions, createRegisterFunction } = await buildEngineWithAbility(
          {
            permissions,
            engineHooks: [
              {
                name: 'before-format::validate.permission',
                fn: generateInvalidateActionHook('read'),
              },
            ],
          }
        );

        expect(ability.rules).toMatchObject(expectedAbilityRules(newPermissions));

        expect(ability.can('read', 'article')).toBeFalsy();
        expect(ability.can('read', 'user')).toBeFalsy();
        expect(createRegisterFunction).toBeCalledTimes(1);
        expect(registerFunctions[0]).toBeCalledTimes(0);
      });
    });

    describe('after-format::validate.permission', () => {
      it('can prevent action register', async () => {
        const permissions = [
          { action: 'read', subject: 'article' },
          { action: 'read', subject: 'user' },
          { action: 'write', subject: 'article' },
        ];
        const newPermissions = [{ action: 'write', subject: 'article' }];
        const { ability, registerFunctions, createRegisterFunction } = await buildEngineWithAbility(
          {
            permissions,
            engineHooks: [
              {
                name: 'after-format::validate.permission',
                fn: generateInvalidateActionHook('read'),
              },
            ],
          }
        );

        expect(ability.rules).toMatchObject(expectedAbilityRules(newPermissions));

        expect(ability.can('read', 'article')).toBeFalsy();
        expect(ability.can('read', 'user')).toBeFalsy();
        expect(ability.can('write', 'article')).toBeTruthy();
        expect(createRegisterFunction).toBeCalledTimes(3);
        expect(registerFunctions[0]).toBeCalledTimes(0);
        expect(registerFunctions[1]).toBeCalledTimes(0);
        expect(registerFunctions[2]).toBeCalledTimes(1);
      });
    });

    describe('*validate* hooks', () => {
      it('execute in the correct order', async () => {
        const permissions = [{ action: 'update' }, { action: 'delete' }, { action: 'view' }];
        const newPermissions = [{ action: 'modify' }, { action: 'remove' }];

        const { ability } = await buildEngineWithAbility({
          permissions,
          engineHooks: [
            {
              name: 'format.permission',
              fn(permission) {
                if (permission.action === 'update') {
                  return {
                    ...permission,
                    action: 'modify',
                  };
                }
                if (permission.action === 'delete') {
                  return {
                    ...permission,
                    action: 'remove',
                  };
                }
                if (permission.action === 'view') {
                  return {
                    ...permission,
                    action: 'read',
                  };
                }
                return permission;
              },
            },
            {
              name: 'before-format::validate.permission',
              fn: generateInvalidateActionHook('modify'),
            },
            {
              name: 'before-format::validate.permission',
              fn: generateInvalidateActionHook('view'),
            },
            {
              name: 'after-format::validate.permission',
              fn: generateInvalidateActionHook('update'),
            },
          ],
        });

        expect(ability.rules).toMatchObject(expectedAbilityRules(newPermissions));

        expect(ability.can('update', 'all')).toBeFalsy();
        expect(ability.can('modify', 'all')).toBeTruthy();
        expect(ability.can('delete', 'all')).toBeFalsy();
        expect(ability.can('remove', 'all')).toBeTruthy();
        expect(ability.can('view', 'all')).toBeFalsy();
      });
    });
  });

  describe('multi-role condition merging', () => {
    it('[condA] + [condB] = [condA OR condB]: both conditions grant access independently', async () => {
      const permissions = [
        {
          action: 'read',
          subject: 'article',
          properties: { fields: ['**'] },
          conditions: ['hasId125'],
        },
        {
          action: 'read',
          subject: 'article',
          properties: { fields: ['**'] },
          conditions: ['hasId200'],
        },
      ];

      const { ability, registerFunctions } = await buildEngineWithAbility({ permissions });

      expect(ability.can('read', subject('article', { id: 125 }))).toBe(true);
      expect(ability.can('read', subject('article', { id: 200 }))).toBe(true);
      expect(ability.can('read', subject('article', { id: 999 }))).toBe(false);

      expect(registerFunctions[0]).toBeCalledWith({
        ..._.omit(permissions[0], ['conditions']),
        condition: { $and: [{ $or: [{ id: 125 }] }] },
      });
      expect(registerFunctions[1]).toBeCalledWith({
        ..._.omit(permissions[1], ['conditions']),
        condition: { $and: [{ $or: [{ id: 200 }] }] },
      });
    });

    it('[condA] + [] = []: unconditional permission grants unrestricted access', async () => {
      const permissions = [
        {
          action: 'read',
          subject: 'article',
          properties: { fields: ['**'] },
          conditions: ['hasId125'],
        },
        {
          action: 'read',
          subject: 'article',
          properties: { fields: ['**'] },
        },
      ];

      const { ability, registerFunctions } = await buildEngineWithAbility({ permissions });

      expect(ability.can('read', 'article')).toBe(true);
      expect(ability.can('read', subject('article', { id: 999 }))).toBe(true);

      expect(registerFunctions[0]).toBeCalledWith({
        ..._.omit(permissions[0], ['conditions']),
        condition: { $and: [{ $or: [{ id: 125 }] }] },
      });
      expect(registerFunctions[1]).toBeCalledWith(_.omit(permissions[1], ['conditions']));
    });
  });

  describe('before-* hooks', () => {
    it('execute in the correct order', async () => {
      let called = '';
      const beforeEvaluateFn = vi.fn(() => {
        called = 'beforeEvaluate';
      });
      const beforeRegisterFn = vi.fn(() => {
        expect(called).toEqual('beforeEvaluate');
        called = 'beforeRegister';
      });
      const permissions = [{ action: 'read', subject: 'article', conditions: [allowedCondition] }];
      await buildEngineWithAbility({
        permissions,
        engineHooks: [
          {
            name: 'before-evaluate.permission',
            fn: beforeEvaluateFn,
          },
          {
            name: 'before-register.permission',
            fn: beforeRegisterFn,
          },
        ],
      });

      expect(beforeEvaluateFn).toBeCalledTimes(1);
      expect(beforeEvaluateFn).toBeCalledWith({
        addCondition: expect.any(Function),
        permission: permissions[0],
      });
      expect(beforeRegisterFn).toBeCalledTimes(1);
      expect(beforeRegisterFn).toBeCalledWith({
        condition: expect.any(Object),
        permission: { ...permissions[0], conditions: undefined, properties: undefined },
      });
      expect(called).toEqual('beforeRegister');
    });

    it('hands hooks a copy of the permission so mutations do not leak', async () => {
      const permissions = [
        { action: 'read', subject: 'article', properties: { fields: ['title'] } },
      ] as Permission[];
      const mutate = ({ permission }: any) => {
        permission.subject = 'user';
        permission.properties.fields.push('secret');
      };

      const { ability } = await buildEngineWithAbility({
        permissions,
        engineHooks: [
          { name: 'before-format::validate.permission', fn: mutate },
          { name: 'after-format::validate.permission', fn: mutate },
          { name: 'before-evaluate.permission', fn: mutate },
          { name: 'before-register.permission', fn: mutate },
        ],
      });

      expect(ability.can('read', 'article', 'title')).toBeTruthy();
      expect(ability.can('read', 'article', 'secret')).toBeFalsy();
      expect(ability.can('read', 'user')).toBeFalsy();
      expect(permissions[0].properties).toEqual({ fields: ['title'] });
    });
  });
});
