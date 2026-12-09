import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';

import { GeneratorError, parseAttributes, resolveAnswers } from '../non-interactive';
// `generate` reads its templates next to the built file, so it is tested from dist/.
import * as strapiGenerators from '../../dist/index.js';

const expectGeneratorError = (fn: () => unknown, flag: string | undefined, message: RegExp) => {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(GeneratorError);
    expect((error as GeneratorError).flag).toBe(flag);
    expect((error as Error).message).toMatch(message);
    return;
  }

  throw new Error('Expected a GeneratorError');
};

describe('resolveAnswers', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'strapi-generators-'));
  });

  afterEach(async () => {
    await fs.remove(dir);
  });

  test.each(['api', 'controller', 'content-type', 'policy', 'middleware', 'migration', 'service'])(
    '%s fails with a clear error when --name is missing',
    (generator) => {
      expectGeneratorError(
        () => resolveAnswers(generator, {}, { dir }),
        '--name',
        /^Missing --name/
      );
      expectGeneratorError(
        () => resolveAnswers(generator, { name: '  ' }, { dir }),
        '--name',
        /^Missing --name/
      );
    }
  );

  test('rejects an unknown generator', () => {
    expectGeneratorError(() => resolveAnswers('model', { name: 'a' }, { dir }), undefined, /model/);
  });

  test('rejects a name that could leave the project folder', () => {
    expectGeneratorError(
      () => resolveAnswers('controller', { name: '../evil' }, { dir }),
      '--name',
      /Invalid --name/
    );
    expectGeneratorError(
      () => resolveAnswers('controller', { name: 'ok', api: '../evil' }, { dir }),
      '--api',
      /Invalid --api/
    );
  });

  test('content-type uses the defaults of the prompts', () => {
    expect(resolveAnswers('content-type', { name: 'Blog post' }, { dir })).toEqual({
      displayName: 'Blog post',
      singularName: 'blog-post',
      pluralName: 'blog-posts',
      kind: 'collectionType',
      attributes: [],
      bootstrapApi: true,
      destination: 'new',
      id: 'blog-post',
    });
  });

  test('content-type takes every answer as a flag', () => {
    expect(
      resolveAnswers(
        'content-type',
        {
          name: 'Home',
          singularName: 'home-page',
          pluralName: 'home-pages',
          kind: 'singleType',
          attributes: 'title:string',
          bootstrapApi: false,
          api: 'pages',
        },
        { dir }
      )
    ).toMatchObject({
      displayName: 'Home',
      singularName: 'home-page',
      pluralName: 'home-pages',
      kind: 'singleType',
      attributes: [{ attributeName: 'title', attributeType: 'string' }],
      bootstrapApi: false,
      destination: 'new',
      id: 'pages',
    });
  });

  test('content-type adds to an existing API only with --api', async () => {
    await fs.ensureDir(path.join(dir, 'src/api/article'));

    expectGeneratorError(
      () => resolveAnswers('content-type', { name: 'article' }, { dir }),
      '--api',
      /The API "article" already exists/
    );
    expect(
      resolveAnswers('content-type', { name: 'article', api: 'article' }, { dir })
    ).toMatchObject({ destination: 'api', api: 'article' });
  });

  test('content-type rejects an invalid kind and equal singular and plural names', () => {
    expectGeneratorError(
      () => resolveAnswers('content-type', { name: 'a', kind: 'single' }, { dir }),
      '--kind',
      /collectionType or singleType/
    );
    expectGeneratorError(
      () => resolveAnswers('content-type', { name: 'Sheep' }, { dir }),
      '--plural-name',
      /--plural-name/
    );
  });

  test('policy and middleware go to the root of the project by default', () => {
    expect(resolveAnswers('policy', { name: 'is-owner' }, { dir })).toEqual({
      id: 'is-owner',
      destination: 'root',
    });
    expect(resolveAnswers('middleware', { name: 'logger' }, { dir })).toEqual({
      name: 'logger',
      destination: 'root',
    });
  });

  test('controller and service go to a new API by default, or to --api', () => {
    expect(resolveAnswers('controller', { name: 'shop' }, { dir })).toEqual({
      id: 'shop',
      destination: 'new',
    });
    expect(resolveAnswers('service', { name: 'mailer', api: 'shop' }, { dir })).toEqual({
      id: 'mailer',
      destination: 'api',
      api: 'shop',
    });
  });

  test('service accepts the names its prompt accepts', () => {
    expect(resolveAnswers('service', { name: 'email_service' }, { dir })).toMatchObject({
      id: 'email_service',
    });
    expectGeneratorError(
      () => resolveAnswers('service', { name: '../evil' }, { dir }),
      '--name',
      /Invalid --name/
    );
  });

  test('--api accepts an existing API whose name is not kebab-case', async () => {
    await fs.ensureDir(path.join(dir, 'src/api/myApi'));

    expect(resolveAnswers('controller', { name: 'foo', api: 'myApi' }, { dir })).toEqual({
      id: 'foo',
      destination: 'api',
      api: 'myApi',
    });
    expectGeneratorError(
      () => resolveAnswers('controller', { name: 'foo', api: 'otherApi' }, { dir }),
      '--api',
      /Invalid --api/
    );
  });

  test('--plugin must name a plugin in src/plugins', async () => {
    await fs.ensureDir(path.join(dir, 'src/plugins/my-plugin'));

    expect(resolveAnswers('api', { name: 'shop', plugin: 'my-plugin' }, { dir })).toEqual({
      id: 'shop',
      isPluginApi: true,
      plugin: 'my-plugin',
    });
    expectGeneratorError(
      () => resolveAnswers('controller', { name: 'shop', plugin: 'nope' }, { dir }),
      '--plugin',
      /Plugins: my-plugin/
    );
    expectGeneratorError(
      () => resolveAnswers('controller', { name: 'shop', plugin: 'my-plugin', api: 'a' }, { dir }),
      '--api',
      /either --api or --plugin/
    );
  });

  describe('--folder', () => {
    const writeGroups = (groups: unknown[]) => {
      return fs.outputJSON(path.join(dir, 'src/content-structure/groups.json'), {
        version: 1,
        sections: { collectionTypes: { groups }, singleTypes: { groups: [] } },
      });
    };

    test('picks an existing folder, nested ones by path, ignoring case', async () => {
      await writeGroups([
        {
          id: 'grp_a',
          name: 'Marketing',
          parent: null,
          children: [{ type: 'group', id: 'grp_b' }],
        },
        { id: 'grp_b', name: 'Blog', parent: 'grp_a', children: [] },
      ]);

      expect(
        resolveAnswers('content-type', { name: 'a', folder: 'marketing' }, { dir })
      ).toMatchObject({ folder: { targetGroupId: 'grp_a' } });
      expect(
        resolveAnswers('content-type', { name: 'a', folder: 'Marketing/Blog' }, { dir })
      ).toMatchObject({ folder: { targetGroupId: 'grp_b' } });
    });

    test('creates a top-level folder, but not a nested one', () => {
      expect(resolveAnswers('content-type', { name: 'a', folder: 'Shop' }, { dir })).toMatchObject({
        folder: { newFolderName: 'Shop' },
      });
      expectGeneratorError(
        () => resolveAnswers('content-type', { name: 'a', folder: 'Shop/Items' }, { dir }),
        '--folder',
        /only top-level folders/
      );
    });

    test('cannot be used with --plugin', async () => {
      await fs.ensureDir(path.join(dir, 'src/plugins/my-plugin'));

      expectGeneratorError(
        () =>
          resolveAnswers('content-type', { name: 'a', plugin: 'my-plugin', folder: 'x' }, { dir }),
        '--folder',
        /--plugin/
      );
    });
  });
});

describe('parseAttributes', () => {
  test('parses name:type pairs and their options', () => {
    expect(
      parseAttributes(
        'title:string, status:enumeration:draft|published ,cover:media,avatar:media:single'
      )
    ).toEqual([
      { attributeName: 'title', attributeType: 'string' },
      { attributeName: 'status', attributeType: 'enumeration', enum: 'draft,published' },
      { attributeName: 'cover', attributeType: 'media', multiple: true },
      { attributeName: 'avatar', attributeType: 'media', multiple: false },
    ]);
  });

  test('returns no attribute for an empty value', () => {
    expect(parseAttributes(undefined)).toEqual([]);
    expect(parseAttributes('')).toEqual([]);
  });

  test.each([
    ['title', /type is missing/],
    ['title:strng', /unknown type "strng"/],
    ['status:enumeration', /needs its values/],
    ['cover:media:many', /single" or "multiple/],
    ['title:string:long', /takes no option/],
    ['title:string,title:text', /listed twice/],
    ['my title:string', /letters/],
  ])('rejects "%s"', (value, message) => {
    expectGeneratorError(() => parseAttributes(value), '--attributes', message);
  });
});

describe('generate with overwrite: false', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'strapi-generators-'));
    // The process runs somewhere else, so a file written relative to the cwd shows up as a failure.
    vi.spyOn(process, 'cwd').mockReturnValue(path.join(dir, 'elsewhere'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.remove(dir);
  });

  test('writes nothing when a file it adds already exists', async () => {
    const answers = resolveAnswers('api', { name: 'shop' }, { dir });

    const first = await strapiGenerators.generate('api', answers, { dir, overwrite: false });
    expect(first.files.map((file: string) => path.relative(dir, file)).sort()).toEqual([
      path.join('src/api/shop/controllers/shop.js'),
      path.join('src/api/shop/routes/shop.js'),
      path.join('src/api/shop/services/shop.js'),
    ]);

    const service = path.join(dir, 'src/api/shop/services/shop.js');
    await fs.writeFile(service, '// edited');
    await fs.remove(path.join(dir, 'src/api/shop/controllers/shop.js'));

    await expect(
      strapiGenerators.generate('api', answers, { dir, overwrite: false })
    ).rejects.toThrow(/already exist: .*services[/\\]shop\.js/);

    expect(await fs.readFile(service, 'utf8')).toBe('// edited');
    expect(await fs.pathExists(path.join(dir, 'src/api/shop/controllers/shop.js'))).toBe(false);
  }, 30000);

  test('writes a migration in database/migrations', async () => {
    const { files } = await strapiGenerators.generate(
      'migration',
      resolveAnswers('migration', { name: 'add-things' }, { dir }),
      { dir, overwrite: false }
    );

    expect(files).toHaveLength(1);
    expect(path.relative(dir, files[0])).toMatch(
      /^database[/\\]migrations[/\\].+\.add-things\.js$/
    );
    expect(await fs.pathExists(path.join(dir, 'elsewhere'))).toBe(false);
  }, 30000);

  test('lists the content-structure file when it assigns a folder', async () => {
    const { files } = await strapiGenerators.generate(
      'content-type',
      resolveAnswers('content-type', { name: 'Recipe', folder: 'Kitchen' }, { dir }),
      { dir, overwrite: false }
    );

    expect(files.map((file: string) => path.relative(dir, file))).toContain(
      path.join('src/content-structure/groups.json')
    );
    expect(await fs.readJSON(path.join(dir, 'src/content-structure/groups.json'))).toMatchObject({
      sections: { collectionTypes: { groups: [{ name: 'Kitchen' }] } },
    });
  }, 30000);
});
