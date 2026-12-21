import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

const READ = 'plugin::content-manager.explorer.read';
const CREATE = 'plugin::content-manager.explorer.create';
const HIDDEN = 'api::target.target';
const HOLDER = 'api::holder.holder';
const UNREFERENCED = 'api::unreferenced.unreferenced';

let ctx: TestApp;
let rq: Rq;
let rqRole: Rq;
let target: { documentId: Data.DocumentID };
let holder: { documentId: Data.DocumentID };

// Hidden from the content manager, and the target of a relation of a displayed content type
const targetModel: ContentTypeDefinition = {
  attributes: { title: { type: 'string' } },
  displayName: 'Target',
  singularName: 'target',
  pluralName: 'targets',
  description: '',
  pluginOptions: { 'content-manager': { visible: false } },
};

// Hidden, and nothing displayed points at it
const unreferencedModel: ContentTypeDefinition = {
  attributes: { title: { type: 'string' } },
  displayName: 'Unreferenced',
  singularName: 'unreferenced',
  pluralName: 'unreferenceds',
  description: '',
  pluginOptions: { 'content-manager': { visible: false } },
};

const holderModel: ContentTypeDefinition = {
  attributes: {
    name: { type: 'string' },
    related: { type: 'relation', relation: 'oneToOne', target: HIDDEN },
  },
  displayName: 'Holder',
  singularName: 'holder',
  pluralName: 'holders',
  description: '',
};

const ROLE_CODE = 'roles-editor-hidden-relation';

const USER = {
  email: 'roles-editor-hidden-relation@test.com',
  password: 'Testing123!',
  firstname: 'Roles',
  lastname: 'Editor',
  roles: [ROLE_CODE],
};

interface Permission {
  action: string;
  subject: string | null;
  properties?: { fields?: string[] };
  conditions?: string[];
}

describe('Roles editor sections: hidden relation targets (#29217)', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-hidden-content-type-roles-editor',
      scaffold(app) {
        scaffoldContentType(app, targetModel);
        scaffoldContentType(app, unreferencedModel);
        scaffoldContentType(app, holderModel);
      },
      seed: {
        adminRoles: [
          {
            name: ROLE_CODE,
            code: ROLE_CODE,
            description: 'Can read the holder, nothing else',
            permissions: [{ action: READ, subject: HOLDER }],
          },
        ],
        adminUsers: [SUPER_ADMIN, USER],
      },
    });
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    rqRole = asRq(await createAdminClient(ctx.server, USER));

    target = await documents(ctx.server, HIDDEN, 'create', {
      data: { title: 'Readable Target Title' },
      status: 'published',
    });
    holder = await documents(ctx.server, HOLDER, 'create', {
      data: { name: 'H', related: target.documentId },
      status: 'published',
    });
  });

  afterAll(stopAllServers);

  const getRole = async () => {
    const { body } = await rq({ method: 'GET', url: '/admin/roles' });

    return body.data.find((role: { code: string }) => role.code === ROLE_CODE);
  };

  const getRolePermissions = async (roleId: number): Promise<Permission[]> => {
    const { body } = await rq({ method: 'GET', url: `/admin/roles/${roleId}/permissions` });

    return body.data;
  };

  const getRelationLabel = async () => {
    const res = await rqRole({
      method: 'GET',
      url: `/content-manager/relations/${HOLDER}/${holder.documentId}/related`,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.results).toHaveLength(1);

    return res.body.results[0];
  };

  const getContentTypesSection = async (
    kind: 'collectionTypes' | 'singleTypes' = 'collectionTypes'
  ) => {
    const role = await getRole();
    const res = await rq({ method: 'GET', url: `/admin/permissions?role=${role.id}` });

    expect(res.statusCode).toBe(200);

    return res.body.data.sections[kind] as {
      actions: Array<{ actionId: string; subjects: string[] }>;
      subjects: Array<{ uid: string; properties: Array<{ value: string; children: unknown[] }> }>;
    };
  };

  const subjectsOf = (
    section: Awaited<ReturnType<typeof getContentTypesSection>>,
    actionId: string
  ) => section.actions.find((action) => action.actionId === actionId)?.subjects ?? [];

  // The Roles editor builds its form from the sections: a content type action is sent for a
  // subject that has a row and is listed under that action, the other cells do not exist for it
  const asTheRolesEditorSends = async (permissions: Permission[]) => {
    const sections = [await getContentTypesSection(), await getContentTypesSection('singleTypes')];
    const contentTypeActions = new Set(sections.flatMap((s) => s.actions.map((a) => a.actionId)));

    return permissions.filter(
      (permission) =>
        !contentTypeActions.has(permission.action) ||
        sections.some(
          (section) =>
            section.subjects.some((row) => row.uid === permission.subject) &&
            subjectsOf(section, permission.action).includes(permission.subject as string)
        )
    );
  };

  test('the Roles editor lists a hidden relation target, for Read only', async () => {
    const section = await getContentTypesSection();

    const row = section.subjects.find((subject) => subject.uid === HIDDEN);

    expect(row).toBeDefined();
    expect(row?.properties.map((property) => property.value)).toEqual(['fields']);
    expect(subjectsOf(section, READ)).toContain(HIDDEN);
    expect(subjectsOf(section, CREATE)).not.toContain(HIDDEN);
    for (const action of ['update', 'delete', 'publish']) {
      expect(subjectsOf(section, `plugin::content-manager.explorer.${action}`)).not.toContain(
        HIDDEN
      );
    }
  });

  test('the Roles editor does not list a hidden type that nothing displayed points at', async () => {
    const section = await getContentTypesSection();
    const listed = section.subjects.map((subject) => subject.uid);

    expect(listed).toContain(HOLDER);
    expect(listed).not.toContain(UNREFERENCED);
    expect(subjectsOf(section, READ)).not.toContain(UNREFERENCED);
  });

  test.each(['admin::user', 'admin::session', 'admin::api-token', 'admin::transfer-token'])(
    'the Roles editor does not list %s, which stays hidden',
    async (uid) => {
      const section = await getContentTypesSection();

      expect(section.subjects.map((subject) => subject.uid)).not.toContain(uid);
      expect(subjectsOf(section, READ)).not.toContain(uid);
    }
  );

  test('a Read grant on the hidden target gives the label, and survives a save of the Roles editor', async () => {
    const role = await getRole();
    const before = await getRolePermissions(role.id);

    // Without a grant the label falls back to the documentId (#27560)
    expect((await getRelationLabel()).title).toBeUndefined();

    const grant: Permission = {
      action: READ,
      subject: HIDDEN,
      properties: { fields: ['title'] },
      conditions: [],
    };
    const send = (permissions: Permission[]) =>
      rq({
        method: 'PUT',
        url: `/admin/roles/${role.id}/permissions`,
        body: {
          permissions: permissions.map(({ action, subject, properties, conditions }) => ({
            action,
            subject,
            properties: properties ?? {},
            conditions: conditions ?? [],
          })),
        },
      });

    const saved = await send([
      ...before.map((permission) =>
        permission.subject === HOLDER
          ? { ...permission, properties: { fields: ['name', 'related'] } }
          : permission
      ),
      grant,
    ]);

    expect(saved.statusCode).toBe(200);
    expect(await getRelationLabel()).toEqual(
      expect.objectContaining({ documentId: target.documentId, title: 'Readable Target Title' })
    );

    // "Save" in the Roles editor with no change: it sends back the cells it lists. Without the
    // hidden target listed, its row is not sent and the grant is deleted (#29217)
    const again = await send(await asTheRolesEditorSends(await getRolePermissions(role.id)));

    expect(again.statusCode).toBe(200);
    expect(
      (await getRolePermissions(role.id)).filter((permission) => permission.subject === HIDDEN)
    ).toEqual([expect.objectContaining({ action: READ, properties: { fields: ['title'] } })]);
    expect((await getRelationLabel()).title).toBe('Readable Target Title');

    // The grant also opens the content manager API for reading that type, and nothing else
    const read = await rqRole({
      method: 'GET',
      url: `/content-manager/collection-types/${HIDDEN}/${target.documentId}`,
    });

    expect(read.statusCode).toBe(200);
    expect(read.body.data.title).toBe('Readable Target Title');

    const create = await rqRole({
      method: 'POST',
      url: `/content-manager/collection-types/${HIDDEN}`,
      body: { title: 'Not allowed' },
    });

    expect(create.statusCode).toBe(403);
  });
});
