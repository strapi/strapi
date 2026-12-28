import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import os from 'node:os';
import path from 'node:path';
import fs from 'fs-extra';

import {
  GENERATOR_NAMES,
  GeneratorError,
  parseAttributes,
  resolveAnswers,
  resolvePrefill,
} from '../non-interactive';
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
          attribute: ['title:string'],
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

  test.each([
    ['controller', { name: 'shop', api: '' }, '--api'],
    ['controller', { name: 'shop', plugin: '  ' }, '--plugin'],
    ['api', { name: 'shop', plugin: '' }, '--plugin'],
    ['content-type', { name: 'a', folder: '' }, '--folder'],
    ['content-type', { name: 'a', kind: '' }, '--kind'],
    ['content-type', { name: 'a', singularName: ' ' }, '--singular-name'],
    ['content-type', { name: 'a', pluralName: '' }, '--plural-name'],
  ])('%s rejects a blank optional flag: %o', (generator, flags, flag) => {
    expectGeneratorError(
      () => resolveAnswers(generator, flags, { dir }),
      flag,
      new RegExp(`^Invalid ${flag}: the value is empty`)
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

    test('fails when groups.json is not valid JSON', async () => {
      await fs.outputFile(path.join(dir, 'src/content-structure/groups.json'), '{ not json');

      expectGeneratorError(
        () => resolveAnswers('content-type', { name: 'a', folder: 'Shop' }, { dir }),
        '--folder',
        /not a valid content-structure file/
      );
    });

    test('fails when the section of the kind is malformed', async () => {
      await fs.outputJSON(path.join(dir, 'src/content-structure/groups.json'), {
        version: 1,
        sections: { collectionTypes: { groups: 'nope' }, singleTypes: { groups: [] } },
      });

      expectGeneratorError(
        () => resolveAnswers('content-type', { name: 'a', folder: 'Shop' }, { dir }),
        '--folder',
        /"collectionTypes" section .* is malformed/
      );
      expect(
        resolveAnswers('content-type', { name: 'a', kind: 'singleType', folder: 'Shop' }, { dir })
      ).toMatchObject({ folder: { newFolderName: 'Shop' } });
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
  test('parses one name:type spec for each attribute, with its option', () => {
    expect(
      parseAttributes([
        'title:string',
        ' status : enumeration : draft, published ',
        'cover:media',
        'avatar:media:single',
      ])
    ).toEqual([
      { attributeName: 'title', attributeType: 'string' },
      { attributeName: 'status', attributeType: 'enumeration', enum: 'draft,published' },
      { attributeName: 'cover', attributeType: 'media', multiple: true },
      { attributeName: 'avatar', attributeType: 'media', multiple: false },
    ]);
  });

  test('splits a spec on its first two colons only', () => {
    expect(parseAttributes(['time:enumeration:at 10:30,at 11:00'])).toEqual([
      { attributeName: 'time', attributeType: 'enumeration', enum: 'at 10:30,at 11:00' },
    ]);
  });

  test('returns no attribute without the flag', () => {
    expect(parseAttributes(undefined)).toEqual([]);
  });

  test.each([
    ['', /value is empty/],
    ['title', /type is missing/],
    ['title:strng', /unknown type "strng"/],
    ['status:enumeration', /needs its values/],
    ['status:enumeration:', /needs its values/],
    ['status:enumeration:draft,,published', /value is empty/],
    ['status:enumeration:draft,', /value is empty/],
    ['status:enumeration:draft|published', /contains "\|"/],
    ['rank:enumeration:1,2,3', /value "1" must start with a letter/],
    ['status:enumeration:draft,!!!', /value "!!!" must start with a letter/],
    ['status:enumeration:draft,Draft,draft', /"draft" and "draft" are the same/],
    ['status:enumeration:in progress,in_progress', /same once normalised to "in_progress"/],
    ['cover:media:many', /single" or "multiple/],
    ['title:string:long', /takes no option/],
    ['title:string:', /takes no option/],
    ['my title:string', /letters/],
    ['a|b:string', /cannot contain "\|"/],
    ['__proto__:string', /reserved name/],
    ['constructor:string', /reserved name/],
    ['prototype:string', /reserved name/],
  ])('rejects "%s" and names it', (spec, message) => {
    expectGeneratorError(() => parseAttributes([spec]), '--attribute', message);
    expectGeneratorError(
      () => parseAttributes([spec]),
      '--attribute',
      new RegExp(`^Invalid --attribute "${spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`)
    );
  });

  test('rejects an attribute given twice', () => {
    expectGeneratorError(
      () => parseAttributes(['title:string', 'title:text']),
      '--attribute',
      /given twice/
    );
  });
});

describe('resolvePrefill', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'strapi-generators-'));
  });

  afterEach(async () => {
    await fs.remove(dir);
  });

  test('returns only the answers of the flags that are given', () => {
    expect(resolvePrefill('controller', {}, { dir }).answers).toEqual({});
    expect(resolvePrefill('controller', { api: 'shop' }, { dir }).answers).toEqual({
      destination: 'api',
      api: 'shop',
    });
    expect(resolvePrefill('middleware', { name: 'logger' }, { dir }).answers).toEqual({
      name: 'logger',
    });
    expect(
      resolvePrefill('content-type', { name: 'Blog post', kind: 'singleType' }, { dir }).answers
    ).toEqual({
      displayName: 'Blog post',
      singularName: 'blog-post',
      pluralName: 'blog-posts',
      kind: 'singleType',
    });
  });

  test('derives the content type names from --name unless they are given', () => {
    expect(
      resolvePrefill('content-type', { name: 'Article', pluralName: 'news' }, { dir }).answers
    ).toEqual({ displayName: 'Article', singularName: 'article', pluralName: 'news' });
    expect(resolvePrefill('content-type', { singularName: 'article' }, { dir }).answers).toEqual({
      singularName: 'article',
    });
  });

  test('leaves a name worked out from --name to its prompt when that name is invalid', () => {
    // pluralize('news') is 'news', so the prompt asks for the plural name.
    expect(resolvePrefill('content-type', { name: 'News' }, { dir }).answers).toEqual({
      displayName: 'News',
      singularName: 'news',
    });
    // '2024-report' is not kebab-case, so the prompts ask for both names.
    expect(resolvePrefill('content-type', { name: '2024 report' }, { dir }).answers).toEqual({
      displayName: '2024 report',
    });
    expectGeneratorError(
      () => resolvePrefill('content-type', { singularName: 'news', pluralName: 'news' }, { dir }),
      '--plural-name',
      /both "news"/
    );
    expectGeneratorError(
      () => resolvePrefill('content-type', { name: 'News', singularName: 'Bad Name' }, { dir }),
      '--singular-name',
      /Invalid --singular-name/
    );
  });

  test('validates the flags that are given', () => {
    expectGeneratorError(
      () => resolvePrefill('controller', { name: '../evil' }, { dir }),
      '--name',
      /Invalid --name/
    );
    expectGeneratorError(
      () => resolvePrefill('content-type', { attribute: ['title'] }, { dir }),
      '--attribute',
      /type is missing/
    );
    expectGeneratorError(
      () => resolvePrefill('service', { plugin: '' }, { dir }),
      '--plugin',
      /value is empty/
    );
  });

  test('resolves --folder once the kind is known', () => {
    const { folder } = resolvePrefill('content-type', { folder: 'Shop' }, { dir });

    expect(folder?.({ kind: 'collectionType', destination: 'new' })).toEqual({
      newFolderName: 'Shop',
    });
    expect(() => folder?.({ kind: 'collectionType', destination: 'plugin' })).toThrow(/--plugin/);
  });

  test('checks --folder before any prompt when --kind is given', async () => {
    await fs.outputJSON(path.join(dir, 'src/content-structure/groups.json'), {
      version: 1,
      sections: { collectionTypes: { groups: [] }, singleTypes: { groups: 'nope' } },
    });

    expectGeneratorError(
      () => resolvePrefill('content-type', { folder: 'Shop', kind: 'singleType' }, { dir }),
      '--folder',
      /"singleTypes" section .* is malformed/
    );
  });

  test('checks that groups.json can be read before any prompt when --kind is not given', async () => {
    await fs.outputFile(path.join(dir, 'src/content-structure/groups.json'), '{ not json');

    expectGeneratorError(
      () => resolvePrefill('content-type', { folder: 'Shop' }, { dir }),
      '--folder',
      /not a valid content-structure file/
    );
  });

  test('refuses names that --name makes the same before any prompt', () => {
    expectGeneratorError(
      () => resolvePrefill('content-type', { name: 'News', pluralName: 'news' }, { dir }),
      '--plural-name',
      /both "news"/
    );
  });
});

describe('the generator names', () => {
  test('are the generators that the plopfile registers', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const plopfile = require('../../dist/plopfile.js');
    const registered: string[] = [];

    (plopfile.default ?? plopfile)({
      setGenerator: (name: string) => registered.push(name),
      setHelper() {},
      setWelcomeMessage() {},
      getDestBasePath: () => '/tmp/src',
    });

    expect(registered).toEqual([...GENERATOR_NAMES]);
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

  test('with a plugin, adds to its index files that already exist', async () => {
    await fs.ensureDir(path.join(dir, 'src/plugins/shop'));

    await strapiGenerators.generate(
      'controller',
      resolveAnswers('controller', { name: 'cart', plugin: 'shop' }, { dir }),
      { dir, overwrite: false }
    );
    const { files } = await strapiGenerators.generate(
      'controller',
      resolveAnswers('controller', { name: 'order', plugin: 'shop' }, { dir }),
      { dir, overwrite: false }
    );

    const index = path.join(dir, 'src/plugins/shop/server/src/controllers/index.js');
    expect(files).toContain(index);
    expect(await fs.readFile(index, 'utf8')).toMatch(/cart[\s\S]*order/);
  }, 30000);

  test('by default (overwrite: true), replaces a file that already exists', async () => {
    const answers = resolveAnswers('service', { name: 'mailer', api: 'mail' }, { dir });
    const service = path.join(dir, 'src/api/mail/services/mailer.js');

    await strapiGenerators.generate('service', answers, { dir });
    await fs.writeFile(service, '// edited');
    const { files } = await strapiGenerators.generate('service', answers, { dir });

    expect(files).toEqual([service]);
    expect(await fs.readFile(service, 'utf8')).not.toBe('// edited');
  }, 30000);

  test('with skipIfExists, keeps a file that already exists and does not refuse it', async () => {
    // A plopfile with one generator, loaded relative to dist/ as `generate` loads its own.
    const plopfile = path.join(dir, 'plopfile.js');
    await fs.outputFile(
      plopfile,
      `module.exports = (plop) => plop.setGenerator('only', {
        prompts: [],
        actions: [
          { type: 'add', path: 'api/x/keep.js', templateFile: 'templates/js/service.js.hbs', skipIfExists: true },
          { type: 'add', path: 'api/x/new.js', templateFile: 'templates/js/service.js.hbs' },
        ],
      });`
    );
    const keep = path.join(dir, 'src/api/x/keep.js');
    await fs.outputFile(keep, '// keep');

    const { files } = await strapiGenerators.generate(
      'only',
      { id: 'x' },
      {
        dir,
        overwrite: false,
        plopFile: path.relative(path.join(__dirname, '../../dist'), plopfile),
      }
    );

    expect(files).toEqual([path.join(dir, 'src/api/x/new.js')]);
    expect(await fs.readFile(keep, 'utf8')).toBe('// keep');
  }, 30000);

  test('refuses a path outside the project', async () => {
    const id = '../../../evil';
    // The controller path is `api/<id>/controllers/<id>.js`, relative to src.
    const target = path.resolve(dir, 'src', `api/${id}/controllers/${id}.js`);

    await expect(
      strapiGenerators.generate('controller', { id, destination: 'new' }, { dir })
    ).rejects.toThrow(/outside the src folder of the project/);
    expect(path.relative(dir, target).startsWith('..')).toBe(true);
    expect(await fs.pathExists(target)).toBe(false);
  }, 30000);

  test('refuses a path outside src, even inside the project', async () => {
    const id = '../../config/evil';
    const target = path.resolve(dir, 'src', `api/${id}/controllers/${id}.js`);

    await expect(
      strapiGenerators.generate('controller', { id, destination: 'new' }, { dir })
    ).rejects.toThrow(/outside the src folder of the project/);
    expect(path.relative(dir, target)).toBe(path.join('config', 'config', 'evil.js'));
    expect(await fs.pathExists(path.join(dir, 'config'))).toBe(false);
  }, 30000);

  test('writes schema.json with two-space indentation and a final newline', async () => {
    await strapiGenerators.generate(
      'content-type',
      resolveAnswers('content-type', { name: 'Page', attribute: [] }, { dir }),
      { dir, overwrite: false }
    );

    const schema = await fs.readFile(
      path.join(dir, 'src/api/page/content-types/page/schema.json'),
      'utf8'
    );
    expect(schema).toContain('\n  "kind": "collectionType",\n');
    expect(schema).toContain('\n    "displayName": "Page"\n');
    expect(schema.endsWith('}\n')).toBe(true);
  }, 30000);

  test('writes a display name with quotes and backslashes as valid JSON', async () => {
    const displayName = 'Say "hi" \\ <now>';

    await strapiGenerators.generate(
      'content-type',
      resolveAnswers(
        'content-type',
        { name: displayName, singularName: 'greeting', attribute: ['title:string'] },
        { dir }
      ),
      { dir, overwrite: false }
    );

    const schema = await fs.readJSON(
      path.join(dir, 'src/api/greeting/content-types/greeting/schema.json')
    );
    expect(schema.info.displayName).toBe(displayName);
    expect(schema.attributes).toEqual({ title: { type: 'string' } });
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

describe('runCLI with flags', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'strapi-generators-'));
  });

  afterEach(async () => {
    await fs.remove(dir);
  });

  test('does not prompt for answers that the flags give', async () => {
    const { files } = await strapiGenerators.runCLI({
      generator: 'content-type',
      flags: {
        name: 'Recipe',
        singularName: 'recipe',
        pluralName: 'recipes',
        kind: 'collectionType',
        attribute: ['title:string'],
        api: 'kitchen',
        bootstrapApi: false,
        folder: 'Kitchen',
      },
      dir,
    });

    expect(files.map((file: string) => path.relative(dir, file)).sort()).toEqual([
      path.join('src/api/kitchen/content-types/recipe/schema.json'),
      path.join('src/content-structure/groups.json'),
    ]);
  }, 30000);

  test('rejects an invalid flag before it prompts', async () => {
    await expect(
      strapiGenerators.runCLI({ generator: 'controller', flags: { api: '../evil' }, dir })
    ).rejects.toThrow(/Invalid --api/);
  });
});
