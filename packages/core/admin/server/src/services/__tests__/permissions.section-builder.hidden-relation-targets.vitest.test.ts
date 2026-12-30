import { afterEach, describe, expect, test } from 'vitest';

import createDefaultSectionBuilder from '../permission/sections-builder';
import { getHiddenRelationTargets } from '../permission/sections-builder/utils';

const READ = 'plugin::content-manager.explorer.read';
const CREATE = 'plugin::content-manager.explorer.create';

type Attributes = Record<string, any>;

const contentType = (
  uid: string,
  { kind = 'collectionType', visible, attributes = {} }: any = {}
) => ({
  uid,
  kind,
  info: { singularName: uid.split('.').pop() },
  pluginOptions: visible === undefined ? {} : { 'content-manager': { visible } },
  attributes: { title: { type: 'string' }, ...attributes },
});

const component = (attributes: Attributes) => ({ attributes });

const relation = (target: string, extra: Attributes = {}) => ({
  type: 'relation',
  relation: 'oneToOne',
  target,
  ...extra,
});

/**
 * Builds the sections the way the Roles editor gets them. The actions mirror what the content
 * manager registers: Read for every content type, the others only for the displayed ones (the
 * content manager shows a type only when `visible` is `true` or missing).
 */
const build = async (contentTypes: Record<string, any>, components: Record<string, any> = {}) => {
  global.strapi = { contentTypes, components } as any;

  const uids = Object.keys(contentTypes);
  // `get(model, 'pluginOptions.content-manager.visible', true) === true`: only a missing value counts as shown
  const displayed = uids.filter((uid) => {
    const visible = contentTypes[uid].pluginOptions['content-manager']?.visible;
    return (visible === undefined ? true : visible) === true;
  });
  const action = (actionId: string, subjects: string[]) => ({
    section: 'contentTypes',
    actionId,
    displayName: actionId.split('.').pop(),
    subjects,
    options: { applyToProperties: ['fields'] },
  });
  const actions = [
    action(CREATE, displayed),
    action(READ, uids),
    action('plugin::content-manager.explorer.update', displayed),
    action('plugin::content-manager.explorer.delete', displayed),
    action('plugin::content-manager.explorer.publish', displayed),
  ];

  return createDefaultSectionBuilder().build(actions as any);
};

const listed = (section: any) => section.subjects.map((s: any) => s.uid).sort();
const actionSubjects = (section: any, actionId: string) =>
  section.actions.find((a: any) => a.actionId === actionId).subjects;

describe('Roles editor sections: hidden content types', () => {
  afterEach(() => {
    delete (global as any).strapi;
  });

  describe('a hidden type that a visible relation points at is listed, under Read only', () => {
    test.each(['oneToOne', 'oneToMany', 'manyToOne', 'manyToMany'])(
      'a %s relation of a displayed content type',
      async (kind) => {
        const { collectionTypes } = await build({
          'api::holder.holder': contentType('api::holder.holder', {
            attributes: { related: relation('api::hidden.hidden', { relation: kind }) },
          }),
          'api::hidden.hidden': contentType('api::hidden.hidden', { visible: false }),
        });

        expect(listed(collectionTypes)).toEqual(['api::hidden.hidden', 'api::holder.holder']);
        expect(actionSubjects(collectionTypes, READ)).toContain('api::hidden.hidden');
        expect(actionSubjects(collectionTypes, CREATE)).not.toContain('api::hidden.hidden');
        for (const other of ['update', 'delete', 'publish']) {
          expect(
            actionSubjects(collectionTypes, `plugin::content-manager.explorer.${other}`)
          ).not.toContain('api::hidden.hidden');
        }
      }
    );

    test('the row gets the fields of the hidden type', async () => {
      const { collectionTypes } = await build({
        'api::holder.holder': contentType('api::holder.holder', {
          attributes: { related: relation('api::hidden.hidden') },
        }),
        'api::hidden.hidden': contentType('api::hidden.hidden', { visible: false }),
      });

      const row = collectionTypes.subjects.find((s: any) => s.uid === 'api::hidden.hidden');

      expect(row.properties).toEqual([
        {
          label: 'Fields',
          value: 'fields',
          children: [{ label: 'title', value: 'title' }],
        },
      ]);
    });

    test('a hidden single type goes to the single types section', async () => {
      const { collectionTypes, singleTypes } = await build({
        'api::holder.holder': contentType('api::holder.holder', {
          attributes: { related: relation('api::settings.settings') },
        }),
        'api::settings.settings': contentType('api::settings.settings', {
          kind: 'singleType',
          visible: false,
        }),
      });

      expect(listed(singleTypes)).toEqual(['api::settings.settings']);
      expect(listed(collectionTypes)).toEqual(['api::holder.holder']);
    });

    test('a relation inside a component of a displayed type', async () => {
      const { collectionTypes } = await build(
        {
          'api::holder.holder': contentType('api::holder.holder', {
            attributes: { block: { type: 'component', component: 'shared.block' } },
          }),
          'api::hidden.hidden': contentType('api::hidden.hidden', { visible: false }),
        },
        { 'shared.block': component({ related: relation('api::hidden.hidden') }) }
      );

      expect(listed(collectionTypes)).toContain('api::hidden.hidden');
    });

    test('a relation inside a component nested in a component', async () => {
      const { collectionTypes } = await build(
        {
          'api::holder.holder': contentType('api::holder.holder', {
            attributes: { block: { type: 'component', component: 'shared.outer' } },
          }),
          'api::hidden.hidden': contentType('api::hidden.hidden', { visible: false }),
        },
        {
          'shared.outer': component({ inner: { type: 'component', component: 'shared.inner' } }),
          'shared.inner': component({ related: relation('api::hidden.hidden') }),
        }
      );

      expect(listed(collectionTypes)).toContain('api::hidden.hidden');
    });

    test('a relation inside a component of a dynamic zone', async () => {
      const { collectionTypes } = await build(
        {
          'api::holder.holder': contentType('api::holder.holder', {
            attributes: { zone: { type: 'dynamiczone', components: ['shared.block'] } },
          }),
          'api::hidden.hidden': contentType('api::hidden.hidden', { visible: false }),
        },
        { 'shared.block': component({ related: relation('api::hidden.hidden') }) }
      );

      expect(listed(collectionTypes)).toContain('api::hidden.hidden');
    });
  });

  describe('everything else that is hidden stays out of the Roles editor', () => {
    test('a hidden type that nothing points at', async () => {
      const { collectionTypes } = await build({
        'api::holder.holder': contentType('api::holder.holder'),
        'api::hidden.hidden': contentType('api::hidden.hidden', { visible: false }),
      });

      expect(listed(collectionTypes)).toEqual(['api::holder.holder']);
      expect(actionSubjects(collectionTypes, READ)).not.toContain('api::hidden.hidden');
    });

    test('the internal creator and review workflow relations to admin::user', async () => {
      const { collectionTypes } = await build({
        'api::holder.holder': contentType('api::holder.holder', {
          attributes: {
            createdBy: relation('admin::user', { visible: false, private: true }),
            updatedBy: relation('admin::user', { visible: false, private: true }),
            strapi_assignee: relation('admin::user', { visible: false }),
          },
        }),
        'admin::user': contentType('admin::user', { visible: false }),
      });

      expect(listed(collectionTypes)).toEqual(['api::holder.holder']);
    });

    test('a media attribute does not make the upload file a relation target', async () => {
      const { collectionTypes } = await build({
        'api::holder.holder': contentType('api::holder.holder', {
          attributes: { cover: { type: 'media', multiple: false, allowedTypes: ['images'] } },
        }),
        'plugin::upload.file': contentType('plugin::upload.file', { visible: false }),
      });

      expect(listed(collectionTypes)).toEqual(['api::holder.holder']);
    });

    test('a polymorphic relation, which has no target', async () => {
      const { collectionTypes } = await build({
        'api::holder.holder': contentType('api::holder.holder', {
          attributes: { anything: { type: 'relation', relation: 'morphToOne' } },
        }),
        'api::hidden.hidden': contentType('api::hidden.hidden', { visible: false }),
      });

      expect(listed(collectionTypes)).toEqual(['api::holder.holder']);
    });

    test('the admin internals, when nothing displayed points at them', async () => {
      const internals = [
        'admin::session',
        'admin::api-token',
        'admin::transfer-token',
        'admin::permission',
        'admin::role',
        'admin::user',
      ];
      const { collectionTypes } = await build({
        'api::holder.holder': contentType('api::holder.holder'),
        ...Object.fromEntries(internals.map((uid) => [uid, contentType(uid, { visible: false })])),
      });

      expect(listed(collectionTypes)).toEqual(['api::holder.holder']);
      for (const uid of internals) {
        expect(actionSubjects(collectionTypes, READ)).not.toContain(uid);
      }
    });

    test('a hidden type that only another hidden type points at', async () => {
      const { collectionTypes } = await build({
        'api::holder.holder': contentType('api::holder.holder', {
          attributes: { related: relation('api::hidden.hidden') },
        }),
        'api::hidden.hidden': contentType('api::hidden.hidden', {
          visible: false,
          attributes: { deeper: relation('api::deeper.deeper') },
        }),
        'api::deeper.deeper': contentType('api::deeper.deeper', { visible: false }),
      });

      expect(listed(collectionTypes)).toEqual(['api::hidden.hidden', 'api::holder.holder']);
    });

    test('a relation to a content type that does not exist', async () => {
      const { collectionTypes } = await build({
        'api::holder.holder': contentType('api::holder.holder', {
          attributes: { related: relation('api::missing.missing') },
        }),
      });

      expect(listed(collectionTypes)).toEqual(['api::holder.holder']);
    });
  });

  describe('what already worked does not change', () => {
    test('a displayed target keeps all its actions', async () => {
      const { collectionTypes } = await build({
        'api::holder.holder': contentType('api::holder.holder', {
          attributes: { related: relation('api::other.other') },
        }),
        'api::other.other': contentType('api::other.other'),
      });

      expect(actionSubjects(collectionTypes, CREATE)).toContain('api::other.other');
      expect(actionSubjects(collectionTypes, READ)).toContain('api::other.other');
    });

    test.each(['false', 0, null])(
      'a type whose `visible` is %j is still listed, for Read only (the filters only hide `false`)',
      async (visible) => {
        const { collectionTypes } = await build({
          'api::holder.holder': contentType('api::holder.holder'),
          'api::odd.odd': contentType('api::odd.odd', { visible }),
        });

        expect(listed(collectionTypes)).toEqual(['api::holder.holder', 'api::odd.odd']);
        expect(actionSubjects(collectionTypes, READ)).toContain('api::odd.odd');
        expect(actionSubjects(collectionTypes, CREATE)).not.toContain('api::odd.odd');
      }
    );
  });
});

// The fixtures are the few properties of a schema the helper reads
const strapiWith = (contentTypes: unknown, components: unknown) =>
  ({ contentTypes, components }) as unknown as Parameters<typeof getHiddenRelationTargets>[0];

describe('getHiddenRelationTargets', () => {
  test('components that use each other in a loop do not loop forever', () => {
    // The fields tree of the Roles editor does not support such components, so this is tested on the helper alone
    const targets = getHiddenRelationTargets(
      strapiWith(
        {
          'api::holder.holder': contentType('api::holder.holder', {
            attributes: {
              block: { type: 'component', component: 'shared.a' },
              related: relation('api::hidden.hidden'),
            },
          }),
          'api::hidden.hidden': contentType('api::hidden.hidden', { visible: false }),
        },
        {
          'shared.a': component({ b: { type: 'component', component: 'shared.b' } }),
          'shared.b': component({ a: { type: 'component', component: 'shared.a' } }),
        }
      )
    );

    expect([...targets]).toEqual(['api::hidden.hidden']);
  });

  test('a component that does not exist is skipped', () => {
    const targets = getHiddenRelationTargets(
      strapiWith(
        {
          'api::holder.holder': contentType('api::holder.holder', {
            attributes: { block: { type: 'component', component: 'shared.missing' } },
          }),
        },
        {}
      )
    );

    expect([...targets]).toEqual([]);
  });
});
