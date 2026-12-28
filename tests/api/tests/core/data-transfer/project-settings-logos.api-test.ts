import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { queryDb, runInServer, scaffoldServerScript, stopAllServers } from '@strapi/tests-shared';

import { setupApp, type TestApp } from '../../helpers';

/**
 * The local data transfer providers are internal APIs with no route: they run in the server
 * (server/project-settings-logos.js), against the running instance. The test reads the logo files
 * the server writes in the app's public folder.
 */

const PROJECT_SETTINGS_KEY = 'core_admin_project-settings';
const LOGO_FILENAME = 'menu_logo_integration.png';

const menuLogoBytes = Buffer.from('integration-menu-logo');

const menuLogo = {
  name: 'menu-logo.png',
  hash: 'menu_logo_integration',
  url: `/uploads/${LOGO_FILENAME}`,
  width: 100,
  height: 100,
  ext: '.png',
  size: menuLogoBytes.length,
  provider: 'local',
};

interface ProjectSettingsLogo {
  url?: string;
  provider?: string;
  __transferBuffer?: string;
}

interface ProjectSettings {
  menuLogo: ProjectSettingsLogo;
  authLogo: ProjectSettingsLogo | null;
}

interface ConfigurationItem {
  type: string;
  value: { key?: string; value?: unknown };
}

let ctx: TestApp;
let logoPath: string;

const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
  runInServer<T>(ctx.server, 'project-settings-logos', action, args);

const setProjectSettings = (value: unknown) => run('setProjectSettings', { value });

const getPersistedProjectSettings = async () => {
  const row = await queryDb<{ value: string }>(ctx.server, 'strapi::core-store', 'findOne', {
    where: { key: PROJECT_SETTINGS_KEY },
  });

  return JSON.parse(row.value) as ProjectSettings;
};

const deleteProjectSettingsRow = () =>
  queryDb(ctx.server, 'strapi::core-store', 'delete', { where: { key: PROJECT_SETTINGS_KEY } });

// The real local-source configuration export, against the running instance: the streamed items
// (it reads the logo bytes from disk via the real upload provider config).
const collectExportedConfiguration = () => run<ConfigurationItem[]>('exportConfiguration');

const findProjectSettings = (items: ConfigurationItem[]) =>
  items.find((item) => item.type === 'core-store' && item.value?.key === PROJECT_SETTINGS_KEY);

describe('Data transfer | admin project-settings logos', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'data-transfer-logos',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/project-settings-logos.js'));
      },
      seed: {},
    });

    const uploadsDir = await run<string>('uploadsDir');
    logoPath = path.join(uploadsDir, LOGO_FILENAME);
    await mkdir(uploadsDir, { recursive: true });
  });

  afterAll(stopAllServers);

  beforeEach(async () => {
    await writeFile(logoPath, menuLogoBytes);
    await setProjectSettings({ menuLogo, authLogo: null });
  });

  afterEach(async () => {
    await rm(logoPath, { force: true });
    await setProjectSettings({ menuLogo: null, authLogo: null });
  });

  test('export embeds the on-disk logo file contents in the configuration stream', async () => {
    const items = await collectExportedConfiguration();
    const projectSettings = findProjectSettings(items);

    expect(projectSettings).toBeDefined();
    const settings = projectSettings?.value.value as ProjectSettings;
    expect(settings.menuLogo.__transferBuffer).toBe(menuLogoBytes.toString('base64'));
    expect(settings.authLogo).toBeNull();
  });

  test('restore re-uploads the logo through the upload provider and strips the transfer buffer', async () => {
    const projectSettings = findProjectSettings(await collectExportedConfiguration());
    expect(projectSettings).toBeDefined();

    // Simulate a clean destination: drop the existing core-store row and the file on disk.
    await deleteProjectSettingsRow();
    await rm(logoPath, { force: true });

    await run('restoreConfiguration', { item: projectSettings });

    // The real local upload provider wrote the file back to disk with the original bytes.
    await expect(access(logoPath)).resolves.toBeUndefined();
    await expect(readFile(logoPath)).resolves.toEqual(menuLogoBytes);

    // The persisted core-store value keeps the logo metadata but never the transfer-only buffer.
    const persisted = await getPersistedProjectSettings();
    expect(persisted.menuLogo.__transferBuffer).toBeUndefined();
    expect(persisted.menuLogo.url).toBe(`/uploads/${LOGO_FILENAME}`);
    expect(persisted.menuLogo.provider).toBe('local');
    expect(persisted.authLogo).toBeNull();
  });

  test('restore re-uploads to a non-local destination provider, persisting its url, provider and a reconstructed mime', async () => {
    const projectSettings = findProjectSettings(await collectExportedConfiguration());
    expect(projectSettings).toBeDefined();

    await deleteProjectSettingsRow();
    await rm(logoPath, { force: true });

    // A stub remote provider (e.g. S3/Cloudinary) replaces the local one in the server, so the
    // real restore wiring (config stream, core-store persistence) runs against a non-local
    // provider without requiring real remote infrastructure.
    const remoteUploads = await run<Array<{ provider?: string; mime?: string; hash?: string }>>(
      'restoreConfigurationToRemoteProvider',
      { item: projectSettings }
    );

    // The destination provider received the destination provider name and a reconstructed
    // Content-Type (admin logos do not persist mime), so remote storage serves a real image.
    expect(remoteUploads).toHaveLength(1);
    expect(remoteUploads[0]).toMatchObject({ provider: 'aws-s3', mime: 'image/png' });

    // Persisted metadata reflects the destination provider and the URL it returned — not the
    // stale local `/uploads/...` path that caused the broken-image bug on remote storage.
    const persisted = await getPersistedProjectSettings();
    expect(persisted.menuLogo.__transferBuffer).toBeUndefined();
    expect(persisted.menuLogo.provider).toBe('aws-s3');
    expect(persisted.menuLogo.url).toBe('https://cdn.example.com/menu_logo_integration.png');
    // No file should have been written to local disk for a remote provider.
    await expect(access(logoPath)).rejects.toThrow();
  });
});
