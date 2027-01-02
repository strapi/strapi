import os from 'os';
import path from 'path';
import fse from 'fs-extra';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apis, plugins, components, contentTypes } from '../__mocks__/mock-strapi-data';
import documentation from '../documentation';
import override from '../override';
import { defaultConfig } from '../../config/default-plugin-config';

/**
 * These tests write to a temporary app directory instead of mocking fs-extra, to check the files
 * a user finds in their project.
 * @see https://github.com/strapi/strapi/issues/22592
 */
describe('Documentation plugin | Documentation files of each api', () => {
  const originalStrapi = global.strapi;

  let appDir: string;
  let overrideService: ReturnType<typeof override>;

  const apiDir = (...segments: string[]) => path.join(appDir, 'src', 'api', ...segments);
  const extensionsDir = (...segments: string[]) =>
    path.join(appDir, 'src', 'extensions', ...segments);

  const readFullDocumentation = (version: string) =>
    fse.readJson(
      extensionsDir('documentation', 'documentation', version, 'full_documentation.json')
    );

  beforeEach(async () => {
    appDir = await fse.mkdtemp(path.join(os.tmpdir(), 'strapi-documentation-'));
    await Promise.all(Object.keys(apis).map((name) => fse.ensureDir(apiDir(name))));

    const dirs = { api: apiDir(), extensions: extensionsDir() };

    global.strapi = {
      dirs: { app: dirs, dist: dirs },
      contentTypes,
      components,
      apis,
      plugins: {
        ...plugins,
        documentation: { service: () => overrideService },
      },
      config: {
        get: (key: string) => (key === 'environment' ? 'development' : defaultConfig),
      },
      log: { info: vi.fn(), warn: vi.fn() },
      plugin(name: string) {
        return this.plugins[name];
      },
      api(name: string) {
        return this.apis[name];
      },
      contentType: (uid: string) => (contentTypes as any)[uid] ?? { attributes: {} },
    } as any;

    overrideService = override({ strapi: global.strapi });
  });

  afterEach(async () => {
    await fse.remove(appDir);
  });

  afterAll(() => {
    global.strapi = originalStrapi;
  });

  it('writes the paths of each api and plugin in its own documentation folder', async () => {
    await documentation({ strapi: global.strapi }).generateFullDoc();

    const { paths } = await readFullDocumentation('1.0.0');

    expect(
      await fse.readJson(apiDir('homepage', 'documentation', '1.0.0', 'homepage.json'))
    ).toEqual({ '/homepage': paths['/homepage'] });
    expect(
      await fse.readJson(apiDir('kitchensink', 'documentation', '1.0.0', 'kitchensink.json'))
    ).toEqual({
      '/kitchensinks': paths['/kitchensinks'],
      '/kitchensinks/{id}': paths['/kitchensinks/{id}'],
    });
    expect(
      await fse.readJson(extensionsDir('upload', 'documentation', '1.0.0', 'upload.json'))
    ).toEqual({
      '/upload/files': paths['/upload/files'],
      '/upload/files/{id}': paths['/upload/files/{id}'],
    });
  });

  it('writes the files in the folder of the requested version', async () => {
    await documentation({ strapi: global.strapi }).generateFullDoc('2.0.0');

    expect(await fse.readdir(apiDir('homepage', 'documentation'))).toEqual(['2.0.0']);
    expect(await fse.readdir(apiDir('homepage', 'documentation', '2.0.0'))).toEqual([
      'homepage.json',
    ]);
  });

  it('does not write a file for an api excluded from generation', async () => {
    overrideService.excludeFromGeneration('kitchensink');

    await documentation({ strapi: global.strapi }).generateFullDoc();

    expect(await fse.pathExists(apiDir('homepage', 'documentation'))).toBe(true);
    expect(await fse.pathExists(apiDir('kitchensink', 'documentation'))).toBe(false);
  });

  it('does not create the folder of an api that has none', async () => {
    await fse.remove(apiDir('kitchensink'));

    await documentation({ strapi: global.strapi }).generateFullDoc();

    expect(await fse.readdir(apiDir())).toEqual(['homepage']);
    expect((await readFullDocumentation('1.0.0')).paths).toHaveProperty(['/kitchensinks']);
  });

  it('deletes the files of the deleted version only', async () => {
    const docService = documentation({ strapi: global.strapi });
    await docService.generateFullDoc('1.0.0');
    await docService.generateFullDoc('2.0.0');

    await docService.deleteDocumentation('1.0.0');

    expect(await fse.readdir(apiDir('homepage', 'documentation'))).toEqual(['2.0.0']);
    expect(await fse.readdir(extensionsDir('upload', 'documentation'))).toEqual(['2.0.0']);
    expect(await fse.readdir(extensionsDir('documentation', 'documentation'))).toEqual(['2.0.0']);
  });
});
