export default {
  collectionName: 'admin_users',
  info: {
    name: 'User',
    description: '',
    singularName: 'user',
    pluralName: 'users',
    displayName: 'User',
  },
  pluginOptions: {
    'content-manager': {
      visible: false,
    },
    'content-type-builder': {
      visible: false,
    },
  },
  attributes: {
    firstname: {
      type: 'string',
      unique: false,
      minLength: 1,
      configurable: false,
      required: false,
    },
    lastname: {
      type: 'string',
      unique: false,
      minLength: 1,
      configurable: false,
      required: false,
    },
    username: {
      type: 'string',
      unique: false,
      configurable: false,
      required: false,
    },
    email: {
      type: 'email',
      minLength: 6,
      configurable: false,
      required: true,
      unique: true,
      private: true,
    },
    password: {
      type: 'password',
      minLength: 6,
      configurable: false,
      required: false,
      private: true,
      searchable: false,
    },
    resetPasswordToken: {
      type: 'string',
      configurable: false,
      private: true,
      searchable: false,
    },
    resetPasswordTokenExpiresAt: {
      type: 'datetime',
      configurable: false,
      private: true,
      searchable: false,
    },
    // sha256 hex of the invitation token; the plaintext is only ever in the invitation link
    registrationToken: {
      type: 'string',
      configurable: false,
      private: true,
      searchable: false,
    },
    registrationTokenExpiresAt: {
      type: 'datetime',
      configurable: false,
      private: true,
      searchable: false,
    },
    isActive: {
      type: 'boolean',
      default: false,
      configurable: false,
      private: true,
    },
    roles: {
      configurable: false,
      private: true,
      type: 'relation',
      relation: 'manyToMany',
      inversedBy: 'users',
      target: 'admin::role',
      // FIXME: Allow setting this
      collectionName: 'strapi_users_roles',
    },
    apiTokens: {
      configurable: false,
      private: true,
      type: 'relation',
      relation: 'oneToMany',
      mappedBy: 'adminUserOwner',
      target: 'admin::api-token',
    },
    blocked: {
      type: 'boolean',
      default: false,
      configurable: false,
      private: true,
    },
    preferedLanguage: {
      type: 'string',
      configurable: false,
      required: false,
      searchable: false,
    },
  },
  config: {
    attributes: {
      resetPasswordToken: {
        hidden: true,
      },
      registrationToken: {
        hidden: true,
      },
      registrationTokenExpiresAt: {
        hidden: true,
      },
    },
  },
};
