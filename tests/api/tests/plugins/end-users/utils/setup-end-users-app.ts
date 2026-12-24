import fs from 'node:fs';
import path from 'node:path';
import { vi } from 'vitest';
import {
  runInServer,
  scaffoldConfig,
  scaffoldDependency,
  scaffoldPlugin,
  scaffoldServerScript,
  type App,
  type Server,
} from '@strapi/tests-shared';

import { setupApp, type SetupAppOptions, type TestApp } from '../../../helpers';
import { STOCK_PROFILE_SCHEMA } from './constants';

/**
 * The end-users plugin's secret. Built at run time, and longer than the 32 characters the plugin
 * asks for, so it never warns that the secret is too short.
 */
export const TEST_SECRET = `end-users-test-${'s'.repeat(40)}`;

/** `admin.secrets.encryptionKey`, which the providers' secrets are encrypted with. */
export const TEST_ENCRYPTION_KEY = `end-users-test-${'k'.repeat(16)}`;

/** The server script that keeps the emails the app sends (`server/end-users-emails.js`). */
export const EMAILS_SCRIPT = 'end-users-emails';

export interface EndUsersOptions {
  /**
   * Merged over the defaults (`secret`, `rateLimit: { enabled: false }`,
   * `migration: { fromUsersPermissions: false }`), key by key. Rate limiting is on by default in
   * the plugin and off here, so a test that signs in many times from one address is not limited:
   * a test about the limit sets `rateLimit: { enabled: true, ... }`.
   *
   * JSON only: the config is a file the server reads at boot. A function (a custom rate limit
   * rule, a Better Auth hook) goes in the `register` of a server script, with
   * `strapi.config.set('plugin::end-users.<path>', fn)`: the test plugin registers before
   * end-users, so the value is there when the plugin reads it.
   */
  pluginConfig?: Record<string, unknown>;
  /**
   * Project attributes for `plugin::end-users.profile`, written the way the Content-Type Builder
   * writes them (`src/extensions/end-users/content-types/profile/schema.json`). A relation's
   * target must be scaffolded too.
   */
  profileAttributes?: Record<string, unknown>;
}

/**
 * Turn a generated app into an end-users app, before its boot: the plugin added as a dependency,
 * Users & Permissions off, the secret, the encryption key, the email capture, and the profile
 * extension when asked. Each call merges into the plugin config written so far.
 */
export const scaffoldEndUsers = (
  app: App,
  { pluginConfig = {}, profileAttributes }: EndUsersOptions = {}
) => {
  scaffoldDependency(app, '@strapi/plugin-end-users');
  scaffoldPlugin(app, 'users-permissions', { enabled: false });
  scaffoldPlugin(app, 'end-users', {
    config: {
      secret: TEST_SECRET,
      rateLimit: { enabled: false },
      // Not asked for: a test that is about the migration sets its own
      migration: { fromUsersPermissions: false },
    },
  });
  scaffoldPlugin(app, 'end-users', { config: pluginConfig });
  // Provider secrets are stored encrypted, which needs a key. Set before boot: the migration
  // encrypts the providers' secrets while the application starts.
  scaffoldConfig(app, 'admin', { secrets: { encryptionKey: TEST_ENCRYPTION_KEY } });
  scaffoldServerScript(app, path.join(__dirname, 'server', `${EMAILS_SCRIPT}.js`));

  if (profileAttributes) {
    scaffoldProfileAttributes(app, profileAttributes);
  }
};

/** The profile extension a project writes: the stock attributes, then the project's. */
export const scaffoldProfileAttributes = (app: App, attributes: Record<string, unknown>) => {
  const file = path.join(
    app.dir,
    'src',
    'extensions',
    'end-users',
    'content-types',
    'profile',
    'schema.json'
  );

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `${JSON.stringify(
      {
        ...STOCK_PROFILE_SCHEMA,
        attributes: { ...STOCK_PROFILE_SCHEMA.attributes, ...attributes },
      },
      null,
      2
    )}\n`
  );
};

/**
 * Replace a scaffolded config file as a whole, where `scaffoldConfig` merges into it: for an app
 * that boots again with another plugin config (a restart in the same file), so no key of the
 * previous config is left over. The shared equivalent would be a `{ replace: true }` option of
 * `scaffoldConfig`.
 */
export const replaceScaffoldedConfig = (
  app: App,
  name: string,
  values: Record<string, unknown>
) => {
  // `scaffoldConfig` writes `config/env/development/<name>.js`, which the app's own
  // `config/<name>.js` requires: emptied, never removed
  const file = path.join(app.dir, 'config', 'env', 'development', `${name}.js`);

  if (fs.existsSync(file)) {
    fs.writeFileSync(file, 'module.exports = {};\n');
  }

  scaffoldConfig(app, name, values);
};

export interface SetupEndUsersAppOptions extends SetupAppOptions, EndUsersOptions {}

/**
 * `setupApp` for an end-users file: generate, empty the database, scaffold the plugin and then
 * the file's own `scaffold`, seed, boot. Content API auth is the plugin's own strategy: nothing is
 * bypassed. Admin users go in the seed plan as usual; end users are signed up through the API.
 */
export const setupEndUsersApp = ({
  pluginConfig,
  profileAttributes,
  scaffold,
  ...options
}: SetupEndUsersAppOptions): Promise<TestApp> =>
  setupApp({
    ...options,
    async scaffold(app) {
      scaffoldEndUsers(app, { pluginConfig, profileAttributes });
      await scaffold?.(app);
    },
  });

/* -------------------------------------------------------------------------------------------------
 * Emails
 * -----------------------------------------------------------------------------------------------*/

export interface SentEmail {
  to: string;
  subject: string;
  html?: string;
  text?: string;
}

/** The emails the app sent since the last `clearSentEmails()`, oldest first. */
export const sentEmails = (server: Server) =>
  runInServer<SentEmail[]>(server, EMAILS_SCRIPT, 'sent');

export const clearSentEmails = (server: Server) => runInServer(server, EMAILS_SCRIPT, 'clear');

/**
 * The emails sent, once `count` of them have: the engine sends them after the response, so they
 * land a moment later. A test that expects none reads `sentEmails()` after a later email that
 * must arrive instead of waiting for nothing.
 */
export const emailsAfter = (server: Server, count: number, timeout = 5000) =>
  vi.waitFor(
    async () => {
      const emails = await sentEmails(server);

      if (emails.length < count) {
        throw new Error(`Expected ${count} email(s), ${emails.length} arrived`);
      }

      return emails;
    },
    { timeout, interval: 20 }
  );
