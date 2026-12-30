import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, SUPER_ADMIN, type Client, type TestApp } from '../../../helpers';
import { row } from '../utils/permissions';
import { setupEndUsersApp } from '../utils/setup-end-users-app';

const USER_UID = 'plugin::end-users.user';

const builderFile = (slug: string, displayName: string) => ({
  version: 2,
  slug,
  displayName,
  appliesTo: { kind: 'types', types: [USER_UID] },
  inputs: [],
  who: { match: 'all', checks: [] },
  which: {
    kind: 'group',
    match: 'all',
    items: [
      {
        kind: 'check',
        target: { path: ['emailVerified'] },
        operator: '$eq',
        value: { kind: 'fixed', value: true },
      },
    ],
  },
  onSave: { stamp: [], locked: [] },
});

/**
 * Changing and deleting a builder condition, over HTTP. A write ends in a restart, which the
 * server script stands in for, so the service goes on refusing writes after the first one: each
 * case that needs a write that goes through starts its own app.
 */
describe('end-users: admin API, builder conditions', () => {
  let ctx: TestApp;
  let rqAdmin: Client;

  const conditionsDir = () => path.join(ctx.app.dir, 'src', 'end-users', 'conditions');
  const fileOf = (slug: string) => path.join(conditionsDir(), `${slug}.json`);
  const readFile = (slug: string) => JSON.parse(fs.readFileSync(fileOf(slug), 'utf8'));

  /** An app whose registry holds `used`, which a role uses, and `spare`, which none does */
  const start = async (name: string) => {
    ctx = await setupEndUsersApp({
      name,
      scaffold(app) {
        // The conditions are read at boot: their files are in place before it
        const dir = path.join(app.dir, 'src', 'end-users', 'conditions');

        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'used.json'), JSON.stringify(builderFile('used', 'Used')));
        fs.writeFileSync(
          path.join(dir, 'spare.json'),
          JSON.stringify(builderFile('spare', 'Spare'))
        );
        scaffoldServerScript(app, path.join(__dirname, 'server/conditions.js'));
      },
    });

    await runInServer(ctx.server, 'conditions', 'createRole', {
      name: 'Uses a condition',
      permissions: [row('plugin::end-users.user.find', null, {}, [{ name: 'api::used' }])],
    });

    rqAdmin = await createAdminClient(ctx.server, SUPER_ADMIN);
  };

  describe('a change, and a second write while the restart is waited for', () => {
    beforeAll(() => start('end-users-admin-conditions-change'));
    afterAll(stopAllServers);

    it('refuses to delete a condition a role uses, and leaves its file', async () => {
      const res = await rqAdmin.delete('/end-users/conditions/used');

      expect(res.status).toBe(400);
      expect(res.body.error.message).toContain('used by 1 role');
      expect(fs.existsSync(fileOf('used'))).toBe(true);
    });

    it('rewrites the file of a condition on a PUT', async () => {
      const res = await rqAdmin.put('/end-users/conditions/spare', {
        body: builderFile('spare', 'Spare, renamed'),
      });

      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ name: 'api::spare' });
      expect(readFile('spare').displayName).toBe('Spare, renamed');
    });

    it('answers 409 to the next write and changes nothing, until the server has restarted', async () => {
      const deleted = await rqAdmin.delete('/end-users/conditions/spare');
      const changed = await rqAdmin.put('/end-users/conditions/used', {
        body: builderFile('used', 'Used, renamed'),
      });

      for (const res of [deleted, changed]) {
        expect(res.status).toBe(409);
        expect(res.body.error.details.code).toBe('CONDITIONS_UPDATING');
      }

      expect(fs.existsSync(fileOf('spare'))).toBe(true);
      expect(readFile('used').displayName).toBe('Used');
    });
  });

  describe('a delete of a condition no role uses', () => {
    beforeAll(() => start('end-users-admin-conditions-delete'));
    afterAll(stopAllServers);

    it('answers 200 and removes the file', async () => {
      const res = await rqAdmin.delete('/end-users/conditions/spare');

      expect(res.status).toBe(200);
      expect(fs.existsSync(fileOf('spare'))).toBe(false);
      expect(fs.existsSync(fileOf('used'))).toBe(true);
    });
  });
});
