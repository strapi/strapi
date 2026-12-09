import { Ability } from '@casl/ability';

import permissionCheckerService from '../permission-checker';
import type { PermissionCheckerService } from '../../types/services';

// The registered contract describes the action shortcuts attached at runtime.
const createService = (strapi: unknown) =>
  permissionCheckerService({ strapi } as any) as unknown as PermissionCheckerService;

const createPermissionsManagerMock = () => ({
  toSubject: (_entity: any, model: string) => model,
  sanitizeOutput: jest.fn((data: any) => data),
  sanitizeQuery: jest.fn((query: any) => query),
  sanitizeInput: jest.fn((data: any) => data),
  validateQuery: jest.fn((query: any) => query),
  validateInput: jest.fn((data: any) => data),
  addPermissionsQueryTo: jest.fn((query: any) => query),
});

const models: Record<string, any> = {
  'api::article.article': {
    uid: 'api::article.article',
    modelType: 'contentType',
    attributes: {
      title: { type: 'string' },
      book: { type: 'relation', relation: 'manyToOne', target: 'api::book.book' },
    },
  },
  'api::book.book': {
    uid: 'api::book.book',
    modelType: 'contentType',
    attributes: { label: { type: 'string' } },
  },
};

const createStrapiMock = (permissionsManager = createPermissionsManagerMock()) => ({
  getModel: jest.fn((uid: string) => models[uid]),
  service: jest.fn(() => ({
    createPermissionsManager: jest.fn(() => permissionsManager),
    actionProvider: {
      unstable_aliases: jest.fn(() => []),
    },
  })),
});

describe('permission-checker', () => {
  test('requiresEntity is true when rules have conditions', () => {
    const strapi = createStrapiMock();
    const userAbility = {
      rulesFor: jest.fn(() => [{ conditions: { locale: 'en' } }]),
      can: jest.fn(),
      cannot: jest.fn(),
    } as unknown as Ability;

    const permissionChecker = createService(strapi).create({
      userAbility,
      model: 'api::article.article',
    });

    expect(permissionChecker.requiresEntity('read')).toBe(true);
  });

  test('requiresEntity is false when rules have no conditions', () => {
    const strapi = createStrapiMock();
    const userAbility = {
      rulesFor: jest.fn(() => [{ conditions: {} }, {}]),
      can: jest.fn(),
      cannot: jest.fn(),
    } as unknown as Ability;

    const permissionChecker = createService(strapi).create({
      userAbility,
      model: 'api::article.article',
    });

    expect(permissionChecker.requiresEntity('read')).toBe(false);
  });

  test.each([
    ['read', 'plugin::content-manager.explorer.read'],
    ['create', 'plugin::content-manager.explorer.create'],
    ['update', 'plugin::content-manager.explorer.update'],
    ['delete', 'plugin::content-manager.explorer.delete'],
    ['publish', 'plugin::content-manager.explorer.publish'],
    ['unpublish', 'plugin::content-manager.explorer.publish'],
    ['discard', 'plugin::content-manager.explorer.update'],
  ] as const)(
    'sanitizedQuery.%s sanitizes and restricts the query for %s',
    async (name, action) => {
      const permissionsManager = createPermissionsManagerMock();
      const strapi = createStrapiMock(permissionsManager);
      const userAbility = { rulesFor: jest.fn(() => []) } as unknown as Ability;
      const query = { page: '1', sort: 'title:asc' };

      const permissionChecker = createService(strapi).create({
        userAbility,
        model: 'api::article.article',
      });

      await permissionChecker.sanitizedQuery[name](query);

      expect(permissionsManager.sanitizeQuery).toHaveBeenCalledWith(query, {
        subject: 'api::article.article',
        action,
      });
      expect(permissionsManager.addPermissionsQueryTo).toHaveBeenCalledWith(query, action);
    }
  );

  test.each(['delete', 'publish', 'update'] as const)(
    'sanitizedQuery.%s keeps the relation filters on a type the user cannot read',
    async (name) => {
      const strapi = createStrapiMock();
      const userAbility = {
        rulesFor: jest.fn(() => []),
        can: jest.fn(() => false),
        cannot: jest.fn(() => true),
      } as unknown as Ability;
      const query = { filters: { book: { label: 'archived' } } } as any;

      const permissionChecker = permissionCheckerService({ strapi } as any).create({
        userAbility,
        model: 'api::article.article',
      });

      await expect(permissionChecker.sanitizedQuery[name](query)).resolves.toEqual(query);
      // A read query can't filter on the entries of a type the user cannot read
      await expect(permissionChecker.sanitizedQuery.read(query)).resolves.toEqual({
        filters: {},
      });
    }
  );

  test('sanitizedQuery defaults to the read action', async () => {
    const permissionsManager = createPermissionsManagerMock();
    const strapi = createStrapiMock(permissionsManager);
    const userAbility = { rulesFor: jest.fn(() => []) } as unknown as Ability;
    const query = {};

    const permissionChecker = createService(strapi).create({
      userAbility,
      model: 'api::article.article',
    });

    await permissionChecker.sanitizedQuery(query);

    expect(permissionsManager.sanitizeQuery).toHaveBeenCalledWith(query, {
      subject: 'api::article.article',
      action: 'plugin::content-manager.explorer.read',
    });
    expect(permissionsManager.addPermissionsQueryTo).toHaveBeenCalledWith(
      query,
      'plugin::content-manager.explorer.read'
    );
  });

  test('sanitizedQuery accepts the action as a plain string', async () => {
    const permissionsManager = createPermissionsManagerMock();
    const strapi = createStrapiMock(permissionsManager);
    const userAbility = { rulesFor: jest.fn(() => []) } as unknown as Ability;
    const query = {};

    const permissionChecker = permissionCheckerService({ strapi } as any).create({
      userAbility,
      model: 'api::article.article',
    });

    await permissionChecker.sanitizedQuery(query, 'plugin::content-manager.explorer.delete');

    expect(permissionsManager.sanitizeQuery).toHaveBeenCalledWith(query, {
      subject: 'api::article.article',
      action: 'plugin::content-manager.explorer.delete',
    });
    expect(permissionsManager.addPermissionsQueryTo).toHaveBeenCalledWith(
      query,
      'plugin::content-manager.explorer.delete'
    );
  });

  describe('readRules', () => {
    const READ = 'plugin::content-manager.explorer.read';
    const bookUid = 'api::book.book';
    const CREATOR = { createdBy: { id: 1 } };

    /**
     * The permissions managers are created from real abilities: they sanitize the fields the
     * ability grants and give the conditions of its rules as query.
     */
    const setup = (rules: ConstructorParameters<typeof Ability>[0], localeCodes?: string[]) => {
      const createPermissionsManager = jest.fn(({ ability }: { ability: Ability }) => {
        const grants = (field: string) =>
          ability
            .rulesFor(READ, bookUid)
            .some((rule) => !rule.fields || rule.fields.includes(field));
        const pickGranted = (value: Record<string, unknown>) =>
          Object.fromEntries(Object.entries(value).filter(([field]) => grants(field)));

        return {
          ...createPermissionsManagerMock(),
          toSubject: (entity: object) => entity,
          sanitizeQuery: jest.fn(async ({ filters, sort }: any) => ({
            filters: filters && pickGranted(filters),
            sort: sort && pickGranted(sort),
          })),
          getQuery: jest.fn(() => ({
            $or: ability.rulesFor(READ, bookUid).map((rule) => rule.conditions ?? {}),
          })),
        };
      });

      const strapi = {
        getModel: jest.fn((uid: string) => models[uid]),
        service: jest.fn(() => ({
          createPermissionsManager,
          actionProvider: { unstable_aliases: jest.fn(() => []) },
        })),
        plugin: jest.fn(() =>
          localeCodes
            ? {
                service: jest.fn((name: string) =>
                  name === 'locales'
                    ? { find: jest.fn(async () => localeCodes.map((code) => ({ code }))) }
                    : { isLocalizedContentType: jest.fn(() => true) }
                ),
              }
            : undefined
        ),
      };

      const { readRules } = permissionCheckerService({ strapi } as any).create({
        userAbility: new Ability(rules),
        model: bookUid,
      });

      return { readRules };
    };

    test('splits the rules, the rules without conditions grouped into one rule', async () => {
      const { readRules } = setup([
        { action: READ, subject: bookUid, fields: ['label'] },
        { action: READ, subject: bookUid, fields: ['id'] },
        { action: READ, subject: bookUid, fields: ['label', 'note'], conditions: CREATOR },
      ]);

      const rules = await readRules.getRules();

      expect(rules).toHaveLength(2);
      expect(rules![0].conditions).toBeUndefined();
      expect(rules![1].conditions).toEqual({ $or: [CREATOR] });
      await expect(rules![0].sanitizeFilters({ label: 'a', note: 'b' })).resolves.toEqual({
        label: 'a',
      });
      await expect(rules![1].sanitizeFilters({ label: 'a', note: 'b' })).resolves.toEqual({
        label: 'a',
        note: 'b',
      });
      await expect(readRules.requiresEntity()).resolves.toBe(true);
      // Only the rules without conditions grant sorts
      await expect(readRules.sanitizeSort({ label: 'asc', note: 'asc' })).resolves.toEqual({
        label: 'asc',
      });
    });

    test('does not split rules that cannot be applied one by one', async () => {
      const { readRules } = setup([
        { action: READ, subject: bookUid },
        { action: READ, subject: bookUid, fields: ['note'], inverted: true, conditions: CREATOR },
      ]);

      await expect(readRules.getRules()).resolves.toBeUndefined();
      await expect(readRules.sanitizeSort({ label: 'asc' })).resolves.toBeUndefined();
      await expect(readRules.requiresEntity()).resolves.toBe(true);
    });

    test('treats a scope on every locale as no condition', async () => {
      const { readRules } = setup(
        [
          {
            action: READ,
            subject: bookUid,
            fields: ['label'],
            conditions: { $and: [{ locale: { $in: ['en', 'fr'] } }] },
          },
        ],
        ['en', 'fr']
      );

      await expect(readRules.requiresEntity()).resolves.toBe(false);
      await expect(readRules.sanitizeSort({ label: 'asc' })).resolves.toEqual({ label: 'asc' });
    });

    test('keeps a scope on some locales as a condition', async () => {
      const localeScope = { $and: [{ locale: { $in: ['en'] } }] };
      const { readRules } = setup(
        [{ action: READ, subject: bookUid, fields: ['label'], conditions: localeScope }],
        ['en', 'fr']
      );

      await expect(readRules.requiresEntity()).resolves.toBe(true);
      await expect(readRules.sanitizeSort({ label: 'asc' })).resolves.toBeUndefined();
      expect((await readRules.getRules())![0].conditions).toEqual({ $or: [localeScope] });
    });

    test('keeps the other conditions of a rule scoped on every locale', async () => {
      const { readRules } = setup(
        [
          {
            action: READ,
            subject: bookUid,
            fields: ['label'],
            conditions: { $and: [{ locale: { $in: ['en', 'fr'] } }, CREATOR] },
          },
        ],
        ['en', 'fr']
      );

      await expect(readRules.requiresEntity()).resolves.toBe(true);
      expect((await readRules.getRules())![0].conditions).toEqual({
        $or: [{ $and: [CREATOR] }],
      });
    });
  });
});

describe('permission-checker action shortcuts', () => {
  const model = 'api::article.article';

  const setup = ({ aliases = [] as string[] } = {}) => {
    const permissionsManager = {
      toSubject: jest.fn((_entity: any, subjectModel: string) => `${subjectModel}#entity`),
      sanitizeQuery: jest.fn(async (query: any) => ({ ...query, sanitized: true })),
      addPermissionsQueryTo: jest.fn(async (query: any) => ({ ...query, permissions: true })),
    };
    const strapi = {
      service: jest.fn(() => ({
        createPermissionsManager: jest.fn(() => permissionsManager),
        actionProvider: { unstable_aliases: jest.fn(() => aliases) },
      })),
    };
    const userAbility = {
      can: jest.fn<boolean, [action: string, subject?: unknown, field?: string]>(() => false),
      cannot: jest.fn<boolean, [action: string, subject?: unknown, field?: string]>(() => true),
      rulesFor: jest.fn<unknown[], [action: string, subject: string]>(() => []),
    };
    const permissionChecker = createService(strapi).create({
      userAbility: userAbility as unknown as Ability,
      model,
    });

    return { permissionChecker, permissionsManager, userAbility };
  };

  test('can.<action> checks the mapped action on the entity subject and field', () => {
    const { permissionChecker, userAbility } = setup();
    userAbility.can.mockReturnValue(true);
    const entity = { id: 1 } as any;

    expect(permissionChecker.can.update(entity, 'title')).toBe(true);
    expect(userAbility.can).toHaveBeenCalledWith(
      'plugin::content-manager.explorer.update',
      `${model}#entity`,
      'title'
    );
  });

  test('can.<action> passes when only an alias of the action is granted', () => {
    const { permissionChecker, userAbility } = setup({ aliases: ['alias::read'] });
    userAbility.can.mockImplementation((action: string) => action === 'alias::read');

    expect(permissionChecker.can.read()).toBe(true);
    expect(userAbility.can).toHaveBeenCalledWith('alias::read', model, undefined);
  });

  test('cannot.<action> checks the mapped action on the model without an entity', () => {
    const { permissionChecker, userAbility } = setup();

    expect(permissionChecker.cannot.publish()).toBe(true);
    expect(userAbility.cannot).toHaveBeenCalledWith(
      'plugin::content-manager.explorer.publish',
      model,
      undefined
    );
  });

  test('cannot.<action> fails when an alias of the action is granted', () => {
    const { permissionChecker, userAbility } = setup({ aliases: ['alias::delete'] });
    userAbility.cannot.mockImplementation((action: string) => action !== 'alias::delete');

    expect(permissionChecker.cannot.delete()).toBe(false);
  });

  const shortcuts = [
    ['read', 'plugin::content-manager.explorer.read'],
    ['create', 'plugin::content-manager.explorer.create'],
    ['update', 'plugin::content-manager.explorer.update'],
    ['delete', 'plugin::content-manager.explorer.delete'],
    ['publish', 'plugin::content-manager.explorer.publish'],
    ['unpublish', 'plugin::content-manager.explorer.publish'],
    ['discard', 'plugin::content-manager.explorer.update'],
  ] as const;

  test.each(shortcuts)('can.%s checks %s', (name, action) => {
    const { permissionChecker, userAbility } = setup();

    permissionChecker.can[name](undefined, 'title');

    expect(userAbility.can).toHaveBeenCalledTimes(1);
    expect(userAbility.can).toHaveBeenCalledWith(action, model, 'title');
  });

  test.each(shortcuts)('cannot.%s checks %s', (name, action) => {
    const { permissionChecker, userAbility } = setup();

    permissionChecker.cannot[name](undefined, 'title');

    expect(userAbility.cannot).toHaveBeenCalledTimes(1);
    expect(userAbility.cannot).toHaveBeenCalledWith(action, model, 'title');
  });

  test.each(shortcuts)('requiresEntity.%s reads the rules of %s', (name, action) => {
    const { permissionChecker, userAbility } = setup();

    expect(permissionChecker.requiresEntity[name]()).toBe(false);
    expect(userAbility.rulesFor).toHaveBeenCalledTimes(1);
    expect(userAbility.rulesFor).toHaveBeenCalledWith(action, model);
  });

  // Controllers pass `null` (relations) and partial objects such as `{ locale }`, not only
  // documents: the contract keeps `entity?: unknown`.
  test('can.read and cannot.read check the model when the entity is null', () => {
    const { permissionChecker, userAbility } = setup();

    permissionChecker.can.read(null, 'title');
    permissionChecker.cannot.read(null, 'title');

    expect(userAbility.can).toHaveBeenCalledWith(
      'plugin::content-manager.explorer.read',
      model,
      'title'
    );
    expect(userAbility.cannot).toHaveBeenCalledWith(
      'plugin::content-manager.explorer.read',
      model,
      'title'
    );
  });

  test('cannot.create checks a partial entity as a subject', () => {
    const { permissionChecker, permissionsManager, userAbility } = setup();

    permissionChecker.cannot.create({ locale: 'fr' });

    expect(permissionsManager.toSubject).toHaveBeenCalledWith({ locale: 'fr' }, model);
    expect(userAbility.cannot).toHaveBeenCalledWith(
      'plugin::content-manager.explorer.create',
      `${model}#entity`,
      undefined
    );
  });

  test('sanitizedQuery.<action> sanitizes the query, then adds the permissions query', async () => {
    const { permissionChecker, permissionsManager } = setup();

    await expect(permissionChecker.sanitizedQuery.update({ page: '1' })).resolves.toEqual({
      page: '1',
      sanitized: true,
      permissions: true,
    });
    expect(permissionsManager.addPermissionsQueryTo).toHaveBeenCalledWith(
      { page: '1', sanitized: true },
      'plugin::content-manager.explorer.update'
    );
  });
});
