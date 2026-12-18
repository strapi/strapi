'use strict';

/**
 * What the permission and compatibility suites set up in the server and no route reaches: the
 * permissions of a built-in role, an end user with a credential account of a known password, the
 * plugin's settings and engine, and a session. All of it goes through the plugin's own services, so the ability cache is cleared as it is in production.
 */

const bcrypt = require('bcryptjs');

const USER_UID = 'plugin::end-users.user';
const ACCOUNT_UID = 'plugin::end-users.account';
const FOLDER_UID = 'api::folder.folder';
const NOTE_UID = 'api::note.note';

/* eslint-disable no-bitwise */
/** A small seeded generator (mulberry32): numbers in [0, 1), the same for the same seed. */
const randomFrom = (seed) => {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;

    let t = state;

    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
/* eslint-enable no-bitwise */

/** Title words: several notes share each one, across owners, so prefix filters match several. */
const WORDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'];

module.exports = {
  actions: {
    /**
     * Replaces every permission of the role with this `type` (`public`, `authenticated`, or
     * `custom` for the first custom role) by `rows`, in one diff. Rows are stored as given.
     */
    async setRolePermissions({ strapi }, { roleType, rows }) {
      const plugin = strapi.plugin('end-users');
      const roles = await plugin.service('role').list();
      const role = roles.find(({ type }) => type === roleType);

      if (!role) {
        throw new Error(`setRolePermissions: there is no role of type "${roleType}"`);
      }

      const permissions = plugin.service('permission');
      const held = await permissions.findForRoles([role.documentId]);

      await permissions.applyDiff(role.documentId, {
        create: rows.map(({ action, subject = null, properties = {}, conditions = [] }) => ({
          action,
          subject,
          properties,
          conditions,
        })),
        update: [],
        delete: held.map(({ documentId }) => documentId),
      });
    },

    /**
     * Creates an end user through the Document Service, with a credential account whose hash is
     * made here from the password the test gives.
     */
    async seedUpUser({ strapi }, opts) {
      const user = await strapi.documents(USER_UID).create({
        data: {
          email: opts.email,
          username: opts.username ?? null,
          name: opts.email.split('@')[0],
          emailVerified: opts.confirmed ?? true,
          banned: opts.blocked ?? false,
          ...(opts.banReason ? { banReason: opts.banReason } : {}),
        },
      });

      if (opts.credential !== false) {
        const hash =
          opts.hash === 'bcrypt'
            ? bcrypt.hashSync(opts.password, 4)
            : await strapi.plugin('end-users').service('engine').get().hashPassword(opts.password);

        await strapi.documents(ACCOUNT_UID).create({
          data: {
            userId: user.documentId,
            providerId: 'credential',
            accountId: user.documentId,
            password: hash,
          },
        });
      }

      return { id: user.id, documentId: user.documentId };
    },

    /** Folders and notes owned by the given users, in one transaction (`seedNotes` in `fixtures.ts`) */
    async seedNotes({ strapi }, { users, folders, notes, seed }) {
      if (users.length === 0 || folders < 1) {
        throw new Error('seedNotes: needs at least one user and one folder');
      }

      const next = randomFrom(seed);
      const pick = (list) => list[Math.floor(next() * list.length)];

      return strapi.db.transaction(async () => {
        const seededFolders = [];

        for (let index = 1; index <= folders; index += 1) {
          const name = `Folder ${index}`;
          const { documentId } = await strapi.documents(FOLDER_UID).create({ data: { name } });

          seededFolders.push({ documentId, name });
        }

        const seededNotes = [];

        for (let index = 1; index <= notes; index += 1) {
          const owner = pick(users);
          const folder = pick(seededFolders).documentId;
          const title = `${pick(WORDS)} ${index}`;
          const shared = next() < 0.25;
          const body = `Body of ${title}`;
          const secret = `secret ${index}`;
          const { documentId } = await strapi.documents(NOTE_UID).create({
            data: {
              title,
              body,
              secret,
              shared,
              owner: { connect: [{ documentId: owner }] },
              folder: { connect: [{ documentId: folder }] },
            },
          });

          seededNotes.push({ documentId, title, body, secret, shared, owner, folder });
        }

        return { folders: seededFolders, notes: seededNotes };
      });
    },

    /** The settings service's `set`, which merges the patch over what is stored */
    async setSettings({ strapi }, { patch }) {
      await strapi.plugin('end-users').service('settings').set(patch);
    },

    /** The engine is built from the settings: a change to sign-up needs it to be built again */
    async reloadEngine({ strapi }) {
      await strapi.plugin('end-users').service('engine').reload();
    },

    /** A session of the user, as the engine opens one at a sign-in: gives its token (a Bearer token) */
    async createSession({ strapi }, { userDocumentId }) {
      const session = await strapi
        .plugin('end-users')
        .service('engine')
        .get()
        .createSession(userDocumentId, {});

      return { token: session.token };
    },

    /** The attributes a permission can name for a content type: what the admin lists in a role */
    visibleFields({ strapi }, { uid }) {
      const { contentTypes } = require('@strapi/utils');

      return contentTypes.getVisibleAttributes(strapi.contentTypes[uid]);
    },
  },
};
