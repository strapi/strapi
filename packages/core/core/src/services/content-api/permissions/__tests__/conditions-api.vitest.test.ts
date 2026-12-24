import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Core } from '@strapi/types';

import instantiatePermissionsUtilities from '..';
import type { ContentApiConditionDefinition } from '../conditions';

const NOTE = 'api::note.note';
const ARTICLE = 'api::article.article';
const USER = 'plugin::end-users.user';

const mine: ContentApiConditionDefinition = {
  name: 'api::mine',
  displayName: 'Mine',
  query: { owner: { documentId: { $eq: '$user.documentId' } } },
};

const sampleUser = { uid: USER, id: 1, documentId: 'u1', roles: [] };

describe('Content API conditions: the utilities an editor calls', () => {
  let p: ReturnType<typeof instantiatePermissionsUtilities>;

  beforeEach(() => {
    global.strapi = {
      isLoaded: false,
      log: { debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
      contentTypes: {},
      apis: {},
      plugins: {},
    } as unknown as Core.Strapi;

    p = instantiatePermissionsUtilities(global.strapi);
  });

  describe('validate', () => {
    it('validates without registering', () => {
      expect(p.conditions.validate(mine).name).toBe('api::mine');
      expect(p.providers.condition.has('api::mine')).toBe(false);
    });

    it('gives a frozen copy, so the caller keeps nothing that can change it', () => {
      const given = { ...mine, query: { owner: { documentId: { $eq: '$user.documentId' } } } };
      const validated = p.conditions.validate(given);

      expect(validated).not.toBe(given);
      expect(Object.isFrozen(validated)).toBe(true);
    });

    it('refuses a static empty query', () => {
      expect(() =>
        p.conditions.validate({ name: 'api::all', displayName: 'All', query: {} })
      ).toThrow(/query/);
    });

    it('throws an error that names the condition and the problem', () => {
      expect(() => p.conditions.validate({ name: 'api::nameless', query: { a: 1 } })).toThrow(
        /api::nameless.*displayName/
      );
      expect(() => p.conditions.validate('api::mine')).toThrow(/needs a name/);
    });
  });

  describe('evaluate', () => {
    it('evaluates for a sample user, and is false without one', () => {
      expect(p.conditions.evaluate(mine, undefined, { user: sampleUser, uid: NOTE })).toEqual({
        owner: { documentId: { $eq: 'u1' } },
      });
      expect(p.conditions.evaluate(mine, undefined, { user: null, uid: NOTE })).toBe(false);
    });

    it('binds the params it is given, and is false when a required one is missing', () => {
      const byState: ContentApiConditionDefinition = {
        name: 'api::by-state',
        displayName: 'By state',
        params: { state: { type: 'string', required: true } },
        query: { state: { $eq: '$params.state' } },
      };

      expect(
        p.conditions.evaluate(byState, { state: 'open' }, { user: sampleUser, uid: NOTE })
      ).toEqual({ state: { $eq: 'open' } });
      expect(p.conditions.evaluate(byState, undefined, { user: sampleUser, uid: NOTE })).toBe(
        false
      );
    });

    it('is false for a type outside the condition subjects', () => {
      const noteOnly = { ...mine, subjects: [NOTE] };

      expect(p.conditions.evaluate(noteOnly, undefined, { user: sampleUser, uid: ARTICLE })).toBe(
        false
      );
    });

    describe('$now', () => {
      beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-11-03T10:00:00Z'));
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it('is the moment of the call', () => {
        const live: ContentApiConditionDefinition = {
          name: 'api::live',
          displayName: 'Live',
          query: { publishAt: { $lte: '$now' } },
        };

        expect(p.conditions.evaluate(live, undefined, { user: null, uid: NOTE })).toEqual({
          publishAt: { $lte: '2026-11-03T10:00:00.000Z' },
        });
      });
    });
  });

  describe('appliesTo', () => {
    it('tells whether a condition applies to a type', () => {
      const noteOnly = { ...mine, subjects: [NOTE] };

      expect(p.conditions.appliesTo(noteOnly, NOTE)).toBe(true);
      expect(p.conditions.appliesTo(noteOnly, ARTICLE)).toBe(false);
    });

    it('applies to every type when the condition names no subjects', () => {
      expect(p.conditions.appliesTo(mine, NOTE)).toBe(true);
      expect(p.conditions.appliesTo(mine, ARTICLE)).toBe(true);
    });

    it('calls a subjects function with the uid', () => {
      const subjects = vi.fn((uid: string) => uid === ARTICLE);
      const byFunction = { ...mine, subjects };

      expect(p.conditions.appliesTo(byFunction, ARTICLE)).toBe(true);
      expect(p.conditions.appliesTo(byFunction, NOTE)).toBe(false);
      expect(subjects).toHaveBeenNthCalledWith(1, ARTICLE);
      expect(subjects).toHaveBeenNthCalledWith(2, NOTE);
    });
  });

  it('registers nothing and works once Strapi has loaded', () => {
    global.strapi.isLoaded = true;

    expect(p.conditions.validate(mine).name).toBe('api::mine');
    expect(p.conditions.evaluate(mine, undefined, { user: sampleUser, uid: NOTE })).toEqual({
      owner: { documentId: { $eq: 'u1' } },
    });
    expect(p.conditions.appliesTo(mine, NOTE)).toBe(true);
    expect(p.providers.condition.values()).toEqual([]);
  });

  describe('the provider', () => {
    it('gives the registered definition from get(name), and a bound handler from getBound', async () => {
      await p.providers.condition.register(mine);

      const definition = p.providers.condition.get('api::mine');

      expect(definition).toMatchObject({ name: 'api::mine', displayName: 'Mine' });
      expect(Object.isFrozen(definition)).toBe(true);

      const bound = p.providers.condition.getBound({ name: 'api::mine' });

      expect(bound?.definition).toBe(definition);
      expect(bound?.handler({ user: sampleUser, permission: { subject: NOTE } })).toEqual({
        owner: { documentId: { $eq: 'u1' } },
      });
      expect(p.providers.condition.getBound('api::gone')).toBeUndefined();
    });

    it('registers a definition that has only a name and any other keys, as given', async () => {
      const handler = vi.fn(() => true);
      const legacy = { name: 'plugin::legacy.always', handler, anything: { nested: 1 } };

      await expect(p.providers.condition.register(legacy)).resolves.toBeDefined();
      await expect(
        p.providers.condition.register({ name: 'plugin::legacy.bare' })
      ).resolves.toBeDefined();

      expect(p.providers.condition.get('plugin::legacy.always')).toBe(legacy);
      expect(p.providers.condition.has('plugin::legacy.bare')).toBe(true);
    });

    it('warns when a definition without a query registers, and still registers it', async () => {
      await p.providers.condition.register({ name: 'plugin::legacy.always', handler: () => true });
      await p.providers.condition.register(mine);

      expect(global.strapi.log.warn).toHaveBeenCalledTimes(1);
      expect(global.strapi.log.warn).toHaveBeenCalledWith(
        expect.stringMatching(/plugin::legacy\.always.*no `query`.*grant nothing/)
      );
      expect(p.providers.condition.has('plugin::legacy.always')).toBe(true);
    });

    it('gives no bound condition for one without a query, so it grants nothing', async () => {
      const handler = vi.fn(() => true);

      await p.providers.condition.register({ name: 'plugin::legacy.always', handler });

      expect(p.providers.condition.getBound('plugin::legacy.always')).toBeUndefined();
      expect(handler).not.toHaveBeenCalled();
    });

    it('refuses Content API fields declared without a query', async () => {
      const declared = {
        stamp: () => null,
        lockedFields: () => [],
        subjects: [NOTE],
        params: {},
      };

      for (const [field, value] of Object.entries(declared)) {
        await expect(
          p.providers.condition.register({ name: 'plugin::partial', [field]: value })
        ).rejects.toThrow(
          `Condition "plugin::partial": ${field} can only be declared with a query`
        );
      }

      expect(p.providers.condition.has('plugin::partial')).toBe(false);
    });

    it('takes odd values under keys a former definition may use, and still needs a name', async () => {
      await expect(
        p.providers.condition.register({
          name: 'plugin::legacy.odd',
          displayName: 3,
          source: 'elsewhere',
        } as never)
      ).resolves.toBeDefined();
      await expect(p.providers.condition.register({ name: 4 } as never)).rejects.toThrow(
        'A Content API condition needs a name'
      );
      await expect(p.providers.condition.register({} as never)).rejects.toThrow(
        'A Content API condition needs a name'
      );
      // A query makes it the Content API's shape, which needs a displayName
      await expect(
        p.providers.condition.register({ name: 'plugin::legacy.bad', query: {} } as never)
      ).rejects.toThrow('displayName must be a non-empty string');
    });
  });
});
