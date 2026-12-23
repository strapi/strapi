import { Ability } from '@casl/ability';

import permissionCheckerService from '../permission-checker';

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

    const permissionChecker = permissionCheckerService({ strapi } as any).create({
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

    const permissionChecker = permissionCheckerService({ strapi } as any).create({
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

      const permissionChecker = permissionCheckerService({ strapi } as any).create({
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

    const permissionChecker = permissionCheckerService({ strapi } as any).create({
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
