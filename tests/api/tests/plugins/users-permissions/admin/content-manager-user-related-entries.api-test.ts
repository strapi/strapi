import fs from 'node:fs';
import path from 'node:path';

import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
  scaffoldContentType,
  stopAllServers,
  type App,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../../../core/content-manager/utils/rq';

const userUid: UID.ContentType = 'plugin::users-permissions.user';

const noteUid: UID.ContentType = 'api::up-note.up-note';
const noteModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'up-note',
  pluralName: 'up-notes',
  displayName: 'Users permissions note',
  draftAndPublish: false,
  attributes: {
    label: { type: 'string' },
    secretNote: { type: 'string' },
    // The `note` relation of the users, hidden in the content manager (see below)
    owner: {
      type: 'relation',
      relation: 'oneToOne',
      target: userUid,
      inversedBy: 'note',
    },
  },
};

// The other side of the relation, on the users: hidden in the content manager (`visible: false`)
const scaffoldUserNoteRelation = (app: App) => {
  const file = path.join(app.dir, 'src', 'extensions', 'users-permissions', 'strapi-server.js');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `'use strict';

module.exports = (plugin) => {
  Object.assign(plugin.contentTypes.user.schema.attributes, {
    note: {
      type: 'relation',
      relation: 'oneToOne',
      target: ${JSON.stringify(noteUid)},
      mappedBy: 'owner',
      visible: false,
    },
  });
  return plugin;
};
`
  );
};

const USER_FIELDS = ['username', 'email', 'password', 'provider', 'confirmed', 'blocked', 'role'];

// Can create, read and update the users, but can't read the notes
const editorRole = {
  name: 'up-users-related-entries',
  code: 'up-users-related-entries',
  description: 'Edits the users, not the notes',
  permissions: ['read', 'create', 'update'].map((action) => ({
    action: `plugin::content-manager.explorer.${action}`,
    subject: userUid,
    properties: { fields: USER_FIELDS },
  })),
};

const editorUser = {
  firstname: 'users',
  lastname: 'Editor',
  email: 'up-users.related-entries@strapi.io',
  password: 'Editor123',
  roles: [editorRole.code],
};

/**
 * The users created and updated from the content manager are returned without the fields of the
 * related entries the admin user can't read.
 *
 * The content manager returns the visible relations of the users as counts. A relation hidden in
 * the content manager (`visible: false`) is populated in full, so the `note` relation of the
 * users is hidden.
 */
describe('Users permissions - content manager users with related entries', () => {
  let ctx: TestApp;
  let editorRq: Rq;

  let noteDocumentId: string;
  let authenticatedRoleId: number;

  const expectNoteIdentifiersOnly = (note: unknown) => {
    expect(note).toEqual(expect.objectContaining({ documentId: noteDocumentId }));
    expect(note).not.toHaveProperty('secretNote');
    expect(note).not.toHaveProperty('label');
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'up-cm-user-related-entries',
      scaffold(app) {
        scaffoldContentType(app, noteModel);
        scaffoldUserNoteRelation(app);
      },
      seed: {
        adminRoles: [editorRole],
        adminUsers: [SUPER_ADMIN, editorUser],
        entries: [
          { uid: noteUid, ref: 'note', data: { label: 'Note label', secretNote: 'Secret note' } },
        ],
      },
    });

    noteDocumentId = ctx.seeded.entries[0].documentId;

    const authenticatedRole = await queryDb<{ id: number }>(
      ctx.server,
      'plugin::users-permissions.role',
      'findOne',
      { where: { type: 'authenticated' } }
    );
    authenticatedRoleId = authenticatedRole.id;

    editorRq = asRq(await createAdminClient(ctx.server, editorUser));
  });

  afterAll(stopAllServers);

  test('create and update return the related entries without the fields the user cannot read', async () => {
    const created = await editorRq({
      method: 'POST',
      url: `/content-manager/collection-types/${userUid}`,
      body: {
        username: 'related-entries-user',
        email: 'related-entries-user@strapi.io',
        password: 'Password1234',
        confirmed: true,
        blocked: false,
        role: authenticatedRoleId,
        note: { connect: [{ documentId: noteDocumentId }] },
      },
    });

    expect(created.statusCode).toBe(201);
    expectNoteIdentifiersOnly(created.body.note);

    const updated = await editorRq({
      method: 'PUT',
      url: `/content-manager/collection-types/${userUid}/${created.body.documentId}`,
      body: { username: 'related-entries-user-2' },
    });

    expect(updated.statusCode).toBe(200);
    expect(updated.body.username).toBe('related-entries-user-2');
    expectNoteIdentifiersOnly(updated.body.note);
  });
});
