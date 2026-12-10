/**
 * Values of the end-users and Users & Permissions packages the tests need. The packages export
 * no `server/src` paths and `import/no-relative-packages` refuses `../../packages/...`, so they are
 * copied here: when a stock schema changes in a package, change it here too.
 */

export const USER_UID = 'plugin::end-users.user';
export const PROFILE_UID = 'plugin::end-users.profile';

export const UP_USER_UID = 'plugin::users-permissions.user';
export const UP_ROLE_UID = 'plugin::users-permissions.role';

/** The password every test user has. Built at run time, and it passes the plugin's rules. */
export const TEST_PASSWORD = ['Passw0rd', 'long'].join('!');

/**
 * The origin a front end signs up from. A request with an `Origin` header is checked against the
 * trusted origins, so the app must trust it (`pluginConfig: { trustedOrigins: [TEST_ORIGIN] }`).
 */
export const TEST_ORIGIN = 'http://localhost:5173';

/** The header that sends a session token, or a Users & Permissions JWT, as a Bearer token. */
export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/**
 * `plugin::end-users.profile` as the plugin ships it (`server/src/content-types/profile`). A
 * project's fields go in `src/extensions/end-users/content-types/profile/schema.json`, which
 * replaces the attribute list as a whole, so it repeats `user`.
 */
export const STOCK_PROFILE_SCHEMA = {
  kind: 'collectionType',
  collectionName: 'eu_profiles',
  info: {
    singularName: 'profile',
    pluralName: 'profiles',
    displayName: 'Profile',
    description: 'Custom data of an end user',
  },
  options: { draftAndPublish: false },
  pluginOptions: {
    i18n: { localized: false },
    graphql: { typeName: { singular: 'EndUserProfile', plural: 'EndUserProfiles' } },
  },
  attributes: {
    user: {
      type: 'relation',
      relation: 'oneToOne',
      target: USER_UID,
      required: true,
      configurable: false,
    },
  },
};

/**
 * `plugin::users-permissions.user` as Users & Permissions ships it
 * (`server/content-types/user`). A project's extension of it repeats these attributes.
 */
export const STOCK_UP_USER_SCHEMA = {
  collectionName: 'up_users',
  info: {
    name: 'user',
    description: '',
    singularName: 'user',
    pluralName: 'users',
    displayName: 'User',
  },
  options: { timestamps: true },
  attributes: {
    username: {
      type: 'string',
      minLength: 3,
      unique: true,
      configurable: false,
      required: true,
    },
    email: { type: 'email', minLength: 6, configurable: false, required: true },
    provider: { type: 'string', configurable: false },
    password: {
      type: 'password',
      minLength: 6,
      configurable: false,
      private: true,
      searchable: false,
    },
    resetPasswordToken: { type: 'string', configurable: false, private: true, searchable: false },
    confirmationToken: { type: 'string', configurable: false, private: true, searchable: false },
    confirmed: { type: 'boolean', default: false, configurable: false },
    blocked: { type: 'boolean', default: false, configurable: false },
    role: {
      type: 'relation',
      relation: 'manyToOne',
      target: UP_ROLE_UID,
      inversedBy: 'users',
      configurable: false,
    },
  },
  config: {
    attributes: {
      resetPasswordToken: { hidden: true },
      confirmationToken: { hidden: true },
      provider: { hidden: true },
    },
  },
};
