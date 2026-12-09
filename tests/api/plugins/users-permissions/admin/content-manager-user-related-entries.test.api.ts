import type { Core, UID } from '@strapi/types';

import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';
import { getContentTypeSchema } from 'api-tests/models';

const userUid: UID.ContentType = 'plugin::users-permissions.user';

const noteUid: UID.ContentType = 'api::up-note.up-note';
const noteModel = {
  kind: 'collectionType',
  singularName: 'up-note',
  pluralName: 'up-notes',
  displayName: 'Users permissions note',
  draftAndPublish: false,
  attributes: {
    label: { type: 'string' },
    secretNote: { type: 'string' },
    // Adds the `note` relation to the users, hidden in the content manager (see below)
    owner: {
      type: 'relation',
      relation: 'oneToOne',
      target: userUid,
      targetAttribute: 'note',
    },
  },
};

const USER_FIELDS = ['username', 'email', 'password', 'provider', 'confirmed', 'blocked', 'role'];

/**
 * The users created and updated from the content manager are returned without the fields of the
 * related entries the admin user can't read.
 *
 * The content manager returns the visible relations of the users as counts. A relation hidden in
 * the content manager (`visible: false`) is populated in full, so the `note` relation of the
 * users is hidden.
 */
describe('Users permissions - content manager users with related entries', () => {
  const builder = createTestBuilder();
  let strapi: Core.Strapi;
  let utils: ReturnType<typeof createUtils>;
  let editorRq: Awaited<ReturnType<typeof createAuthRequest>>;

  let roleId: string | number;
  let userId: string | number;
  let noteDocumentId: string;
  let authenticatedRoleId: number;

  const expectNoteIdentifiersOnly = (note: unknown) => {
    expect(note).toEqual(expect.objectContaining({ documentId: noteDocumentId }));
    expect(note).not.toHaveProperty('secretNote');
    expect(note).not.toHaveProperty('label');
  };

  beforeAll(async () => {
    await builder.addContentTypes([noteModel]).build();

    const userSchema = await getContentTypeSchema(userUid);
    userSchema.attributes.note.visible = false;
    const ctbStrapi = await createStrapiInstance({ buildGraphqlSchema: false });
    await ctbStrapi
      .plugin('content-type-builder')
      .service('content-types')
      .editContentType(userUid, { contentType: userSchema });
    await ctbStrapi.destroy();

    strapi = await createStrapiInstance();
    utils = createUtils(strapi);

    const note = await strapi.documents(noteUid).create({
      data: { label: 'Note label', secretNote: 'Secret note' },
    });
    noteDocumentId = note.documentId;

    const authenticatedRole = await strapi.db
      .query('plugin::users-permissions.role')
      .findOne({ where: { type: 'authenticated' } });
    authenticatedRoleId = authenticatedRole.id;

    // Can create, read and update the users, but can't read the notes
    const role = await utils.createRole({
      name: 'up-users-related-entries',
      description: 'Edits the users, not the notes',
    });
    roleId = role.id;
    await utils.assignPermissionsToRole(
      role.id,
      ['read', 'create', 'update'].map((action) => ({
        action: `plugin::content-manager.explorer.${action}`,
        subject: userUid,
        properties: { fields: USER_FIELDS },
      }))
    );

    const user = await utils.createUser({
      firstname: 'users',
      lastname: 'Editor',
      email: 'up-users.related-entries@strapi.io',
      roles: [role.id],
    });
    userId = user.id;
    editorRq = await createAuthRequest({ strapi, userInfo: user });
  });

  afterAll(async () => {
    await utils.deleteUsersById([userId]);
    await utils.deleteRolesById([roleId]);

    await strapi.destroy();
    await builder.cleanup();
  });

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
