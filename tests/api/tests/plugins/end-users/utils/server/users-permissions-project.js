'use strict';

const { randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');

/**
 * Seeds a project that has used the Users & Permissions plugin, through the plugin itself: roles
 * and permissions, the plugin's stores, users with the project's fields, a memo, admin
 * permissions on the plugin, an admin editor and an API token. It runs in an app where Users &
 * Permissions is on (`setupUsersPermissionsProject` in `../users-permissions-project.ts`), on an
 * empty database: every file has its own app, so nothing from a previous seed is there to clear.
 */

const UP_USER = 'plugin::users-permissions.user';
const UP_ROLE = 'plugin::users-permissions.role';
const UP_PERMISSION = 'plugin::users-permissions.permission';
const MEMO = 'api::memo.memo';
const ORGANIZATION = 'api::organization.organization';
const FILE = 'plugin::upload.file';

const UP = 'plugin::users-permissions';

const AVATAR_NAME = 'migration-fixture-avatar.png';
const ADMIN_EDITOR_EMAIL = 'editor@example.com';
const API_TOKEN_NAME = 'legacy-reader';

const LATE_USERS = new Set(['aliceDuplicate', 'erinUpper']);

const USER_SPECS = [
  {
    key: 'alice',
    email: 'Alice@Example.com',
    username: 'Alice',
    provider: 'local',
    confirmed: true,
    blocked: false,
    role: 'authenticated',
    password: true,
  },
  {
    key: 'aliceDuplicate',
    email: 'alice@example.com',
    username: 'alice.second',
    provider: 'local',
    confirmed: true,
    blocked: false,
    role: 'authenticated',
    password: true,
  },
  // Its username is set to `jo` once it exists: the plugin's minimum length refuses it at sign-up
  {
    key: 'bob',
    email: 'bob@example.com',
    username: 'bob',
    provider: 'local',
    confirmed: false,
    blocked: false,
    role: 'authenticated',
    password: true,
  },
  {
    key: 'carol',
    email: 'carol@example.com',
    username: 'carol',
    provider: 'github',
    confirmed: true,
    blocked: false,
    role: 'authenticated',
    password: false,
  },
  {
    key: 'dave',
    email: 'dave@example.com',
    username: 'dave',
    provider: 'local',
    confirmed: true,
    blocked: true,
    role: 'editors',
    password: true,
  },
  {
    key: 'erinUpper',
    email: 'erin.upper@example.com',
    username: 'ERIN',
    provider: 'local',
    confirmed: true,
    blocked: false,
    role: 'editorsLower',
    password: true,
  },
  {
    key: 'erin',
    email: 'erin@example.com',
    username: 'erin',
    provider: 'local',
    confirmed: true,
    blocked: false,
    role: 'authenticated',
    password: true,
  },
  {
    key: 'frank',
    email: 'frank@example.com',
    username: 'frank@home',
    provider: 'local',
    confirmed: true,
    blocked: false,
    role: 'authenticated',
    password: true,
  },
];

const AUTHENTICATED_ACTIONS = [
  `${UP}.user.me`,
  `${UP}.user.find`,
  `${UP}.user.update`,
  `${UP}.role.find`,
  // Twice on purpose: a role can carry the same action in two rows
  `${MEMO}.find`,
  `${MEMO}.find`,
  `${MEMO}.create`,
  `${UP}.auth.changePassword`,
  `${UP}.auth.connect`,
];

const ADMIN_EDITOR_ACTIONS = [
  { action: `${UP}.roles.read`, subject: null, properties: {}, conditions: [] },
  { action: `${UP}.providers.read`, subject: null, properties: {}, conditions: [] },
  { action: `${UP}.email-templates.update`, subject: null, properties: {}, conditions: [] },
  {
    action: 'plugin::content-manager.explorer.read',
    subject: UP_USER,
    properties: { fields: ['username', 'email', 'company'] },
    conditions: [],
  },
];

const seedStores = async (strapi, { origin, githubSecret }) => {
  const store = strapi.store({ type: 'plugin', name: 'users-permissions' });

  await store.set({
    key: 'advanced',
    value: {
      unique_email: false,
      allow_register: true,
      email_confirmation: true,
      email_confirmation_redirection: `${origin}/confirmed`,
      email_reset_password: `${origin}/reset`,
      default_role: 'authenticated',
    },
  });

  const grant = (await store.get({ key: 'grant' })) ?? {};

  grant.email = { ...grant.email, enabled: true };
  grant.github = {
    ...grant.github,
    enabled: true,
    key: 'gh-client',
    secret: githubSecret,
    scope: ['user:email'],
    callback: `${origin}/connect/github`,
  };
  grant.auth0 = { ...grant.auth0, enabled: true, subdomain: 'tenant' };
  grant.twitter = { ...grant.twitter, enabled: true };
  grant.instagram = { ...grant.instagram, enabled: true };
  grant.cognito = {
    ...grant.cognito,
    enabled: false,
    jwksurl: 'https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Abc123/.well-known/jwks.json',
  };
  await store.set({ key: 'grant', value: grant });

  const email = await store.get({ key: 'email' });

  email.reset_password.options = {
    ...email.reset_password.options,
    object: 'Reset your password',
    message: '<p>Hi <%= USER.username %>: <%= URL %>?code=<%= TOKEN %></p>',
  };
  email.email_confirmation.options = {
    ...email.email_confirmation.options,
    message: '<p><%= URL %>?confirmation=<%= CODE %> from <%= SERVER_URL %></p>',
  };
  await store.set({ key: 'email', value: email });
};

const seedAdmin = async (strapi) => {
  const editor = await strapi.db.query('admin::role').findOne({ where: { code: 'strapi-editor' } });

  await strapi.service('admin::role').addPermissions(editor.id, ADMIN_EDITOR_ACTIONS);

  const adminEditor = {
    email: ADMIN_EDITOR_EMAIL,
    password: `${randomBytes(9).toString('base64url')}Aa1`,
  };

  await strapi.service('admin::user').create({
    ...adminEditor,
    firstname: 'Edie',
    lastname: 'Editor',
    roles: [editor.id],
    isActive: true,
    registrationToken: null,
  });

  await strapi.service('admin::api-token').create({
    name: API_TOKEN_NAME,
    description: '',
    type: 'custom',
    permissions: [`${UP}.user.find`],
    lifespan: null,
  });

  return adminEditor;
};

const pickIds = ({ id, documentId }) => ({ id, documentId });

module.exports = {
  actions: {
    /**
     * `{ password, origin }` in; the project out (`UsersPermissionsProject` without its tokens,
     * which the test process signs or asks for).
     */
    async seed({ strapi }, { password, origin }) {
      const githubSecret = randomBytes(16).toString('hex');
      const confirmationToken = randomBytes(20).toString('hex');
      const query = (uid) => strapi.db.query(uid);
      const documents = (uid) => strapi.documents(uid);

      // Roles and what they may do
      const builtIn = (type) => query(UP_ROLE).findOne({ where: { type } });
      const roles = {
        public: await builtIn('public'),
        authenticated: await builtIn('authenticated'),
        editors: await query(UP_ROLE).create({
          data: { name: 'Editors', description: 'Writes memos', type: 'editors' },
        }),
        // Another type, since the plugin keeps one role per type
        editorsLower: await query(UP_ROLE).create({
          data: {
            name: 'editors',
            description: 'The same name, lower case',
            type: 'editors_lower',
          },
        }),
      };

      const grants = [
        [roles.public.id, [`${MEMO}.find`]],
        [roles.authenticated.id, AUTHENTICATED_ACTIONS],
        [roles.editors.id, [`${MEMO}.update`, `${UP}.user.destroy`]],
      ];

      for (const [roleId, actions] of grants) {
        for (const action of actions) {
          await query(UP_PERMISSION).create({ data: { action, role: roleId } });
        }
      }

      await seedStores(strapi, { origin, githubSecret });

      // What alice points at
      const acme = await documents(ORGANIZATION).create({ data: { name: 'Acme' } });
      const globex = await documents(ORGANIZATION).create({ data: { name: 'Globex' } });
      const file = await documents(FILE).create({
        data: {
          name: AVATAR_NAME,
          hash: `avatar_${randomBytes(4).toString('hex')}`,
          ext: '.png',
          mime: 'image/png',
          size: 1.2,
          url: '/uploads/avatar.png',
          provider: 'local',
          folderPath: '/',
        },
      });

      // Users, in order, through the plugin's own service (which hashes the password)
      const users = {};
      const userService = strapi.plugin('users-permissions').service('user');

      for (const spec of USER_SPECS.filter(({ key }) => !LATE_USERS.has(key))) {
        const extra =
          spec.key === 'alice'
            ? {
                company: 'Acme',
                tags: ['vip', 'beta'],
                seo: { metaTitle: 'Alice' },
                avatar: file.id,
                organization: acme.documentId,
                favorites: [acme.documentId, globex.documentId],
              }
            : {};

        const created = await userService.add({
          username: spec.username,
          email: spec.email,
          provider: spec.provider,
          ...(spec.password ? { password } : {}),
          confirmed: spec.confirmed,
          blocked: spec.blocked,
          role: roles[spec.role].documentId,
          ...extra,
        });

        users[spec.key] = {
          id: created.id,
          documentId: created.documentId,
          email: spec.email,
          username: spec.username,
          password: spec.password ? password : null,
        };
      }

      // The two whose spelling differs only in case go in last, straight into the table: the
      // plugin's own checks would refuse them, and they are what the de-duplication has to handle
      const mysql = strapi.db.dialect.client === 'mysql';

      for (const spec of USER_SPECS.filter(({ key }) => LATE_USERS.has(key))) {
        // Strapi puts a unique index on `username` (`unique: true`), not on `email`, and MySQL's
        // collation is case-insensitive: `ERIN` next to `erin` cannot be inserted there
        if (mysql && spec.key === 'erinUpper') {
          continue;
        }

        const created = await query(UP_USER).create({
          data: {
            documentId: randomBytes(12).toString('hex'),
            username: spec.username,
            email: spec.email,
            provider: spec.provider,
            password: bcrypt.hashSync(password, 10),
            confirmed: spec.confirmed,
            blocked: spec.blocked,
            role: roles[spec.role].id,
            publishedAt: new Date(),
          },
        });

        users[spec.key] = {
          id: created.id,
          documentId: created.documentId,
          email: spec.email,
          username: spec.username,
          password,
        };
      }

      // Too short for the plugin's own validation, which is how a project got one in the first place
      await query(UP_USER).update({ where: { id: users.bob.id }, data: { username: 'jo' } });
      users.bob.username = 'jo';
      await query(UP_USER).update({ where: { id: users.bob.id }, data: { confirmationToken } });
      await query(UP_USER).update({
        where: { id: users.alice.id },
        data: { resetPasswordToken: randomBytes(20).toString('hex') },
      });

      const memo = await documents(MEMO).create({
        data: { title: 'Welcome', author: users.alice.documentId },
      });

      // The Document Service has to have linked the avatar to alice
      const linked = await strapi.db
        .getConnection('files_related_mph')
        .where({ related_id: users.alice.id, related_type: UP_USER, field: 'avatar' })
        .count({ count: '*' })
        .first();

      if (Number(linked?.count) === 0) {
        throw new Error("seed: the Document Service did not link the avatar file to alice's user");
      }

      const adminEditor = await seedAdmin(strapi);

      return {
        users,
        roles: {
          public: pickIds(roles.public),
          authenticated: pickIds(roles.authenticated),
          editors: pickIds(roles.editors),
          editorsLower: pickIds(roles.editorsLower),
        },
        githubSecret,
        confirmationToken,
        adminEditor,
        ids: { memo: memo.id, organization: acme.id, file: file.id },
      };
    },
  },
};
