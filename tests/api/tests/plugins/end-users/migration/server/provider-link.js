'use strict';

const path = require('node:path');

/**
 * What the provider-link file does in the server: Facebook's Graph API answered by the test (the
 * server's `fetch` is replaced, and anything else goes to the real one), and the pending links of
 * a migration written for a user. The plugin's own helper for the link's identifier is loaded from
 * its build, by path: its package exports no such file.
 */

const state = { handler: null };

const json = (body) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const GRAPH = 'https://graph.facebook.com';

/** The Graph API, as Facebook answers this app for the user whose profile is given */
const single = (appId, profile) => (url) => {
  if (url.startsWith(`${GRAPH}/v24.0/oauth/access_token`)) {
    return json({ access_token: 'facebook-access', token_type: 'bearer', expires_in: 3600 });
  }

  if (url.startsWith(`${GRAPH}/debug_token`)) {
    return json({ data: { is_valid: true, app_id: appId, user_id: profile.id } });
  }

  if (url.startsWith(`${GRAPH}/me`)) {
    return json({ ...profile, picture: { data: { url: 'https://example.com/picture.png' } } });
  }

  return undefined;
};

/**
 * Several browsers at once, one per profile, each with a code and an access token of its own so
 * the Graph API's answers tell them apart.
 */
const many = (appId, profiles) => {
  const indexOf = (name, url, init) => {
    const text = [
      url,
      String(init?.body ?? ''),
      JSON.stringify(Object.fromEntries(new Headers(init?.headers).entries())),
    ].join(' ');
    const found = new RegExp(`${name}-(\\d+)`).exec(text);

    return found ? Number(found[1]) : -1;
  };

  return (url, init) => {
    const code = indexOf('facebook-code', url, init);
    const token = indexOf('facebook-access', url, init);

    if (url.startsWith(`${GRAPH}/v24.0/oauth/access_token`) && code >= 0) {
      return json({ access_token: `facebook-access-${code}`, token_type: 'bearer' });
    }

    if (token < 0) {
      return undefined;
    }

    if (url.startsWith(`${GRAPH}/debug_token`)) {
      return json({ data: { is_valid: true, app_id: appId, user_id: profiles[token].id } });
    }

    return url.startsWith(`${GRAPH}/me`)
      ? json({ ...profiles[token], picture: { data: { url: 'https://example.com/p.png' } } })
      : undefined;
  };
};

const pendingLink = () =>
  require(
    path.join(
      path.dirname(require.resolve('@strapi/plugin-end-users/package.json')),
      'dist',
      'server',
      'utils',
      'pending-link.js'
    )
  );

const addPendingLink = async (strapi, { provider, email, userDocumentId }) => {
  const { pendingLinkIdentifier, pendingLinkSecret } = pendingLink();

  await strapi.db.query('plugin::end-users.verification').create({
    data: {
      identifier: pendingLinkIdentifier(provider, email, pendingLinkSecret(strapi)),
      value: userDocumentId,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
  });
};

module.exports = {
  register() {
    const original = globalThis.fetch;

    globalThis.fetch = async (url, init) => {
      const normalized = typeof url === 'string' ? url : (url?.url ?? String(url));
      const response = state.handler ? await state.handler(normalized, init) : undefined;

      return response !== undefined ? response : original.call(globalThis, url, init);
    };
  },

  actions: {
    /** From now until `clearGraphApi`, the Graph API answers for one profile */
    setGraphApi(_context, { appId, profile }) {
      state.handler = single(appId, profile);
    },

    /** The same for several browsers, one profile each (`facebook-code-N` is the Nth) */
    setGraphApiForMany(_context, { appId, profiles }) {
      state.handler = many(appId, profiles);
    },

    clearGraphApi() {
      state.handler = null;
    },

    /**
     * A user of the new engine with a pending link of Facebook for their address, as a migration
     * leaves one.
     */
    async createUserWithLink({ strapi }, { email }) {
      const user = await strapi.documents('plugin::end-users.user').create({
        data: { email, name: 'Linked', emailVerified: true },
      });

      await addPendingLink(strapi, {
        provider: 'facebook',
        email,
        userDocumentId: user.documentId,
      });

      return user.documentId;
    },

    /** A pending link no migration records, written by hand */
    async createPendingLink({ strapi }, args) {
      await addPendingLink(strapi, args);
    },
  },
};
