import os from 'node:os';
import path from 'node:path';
import fse from 'fs-extra';

import { generate } from '../../generators';

const mockPrettierFormat = jest.fn();

jest.mock('prettier', () => ({
  resolveConfigFile: jest.fn().mockResolvedValue(null),
  resolveConfig: jest.fn().mockResolvedValue({}),
  format: (...args: unknown[]) => mockPrettierFormat(...args),
}));

const createStrapi = () => ({
  contentTypes: {
    'api::article.article': {
      uid: 'api::article.article',
      modelType: 'contentType',
      kind: 'collectionType',
      info: { singularName: 'article', pluralName: 'articles', displayName: 'Article' },
      options: {},
      attributes: { title: { type: 'string' } },
    },
  },
  components: {
    'default.seo': {
      uid: 'default.seo',
      modelType: 'component',
      category: 'default',
      info: { displayName: 'SEO' },
      options: {},
      attributes: { metaTitle: { type: 'string' } },
    },
  },
});

describe('generate', () => {
  let pwd: string;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  const generatedFile = (filename: string) => path.join(pwd, 'types', 'generated', filename);

  beforeEach(async () => {
    pwd = await fse.mkdtemp(path.join(os.tmpdir(), 'strapi-typegen-'));
    mockPrettierFormat.mockReset();
    jest.spyOn(console, 'info').mockImplementation(() => {});
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    error = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await fse.remove(pwd);
  });

  test('writes the formatted definitions', async () => {
    mockPrettierFormat.mockImplementation(async (content: string) => `// formatted\n${content}`);

    await generate({
      strapi: createStrapi(),
      pwd,
      artifacts: { contentTypes: true, components: true },
    });

    expect(await fse.readFile(generatedFile('contentTypes.d.ts'), 'utf8')).toMatch(
      /^\/\/ formatted\n/
    );
    expect(await fse.readFile(generatedFile('components.d.ts'), 'utf8')).toMatch(
      /^\/\/ formatted\n/
    );
    expect(warn).not.toHaveBeenCalled();
  });

  test('writes the definitions unformatted and warns once per file when formatting throws', async () => {
    mockPrettierFormat.mockRejectedValue(new Error('a prettier plugin failed'));

    await generate({
      strapi: createStrapi(),
      pwd,
      artifacts: { contentTypes: true, components: true },
    });

    const contentTypes = await fse.readFile(generatedFile('contentTypes.d.ts'), 'utf8');
    const components = await fse.readFile(generatedFile('components.d.ts'), 'utf8');

    expect(contentTypes).toContain('interface ApiArticleArticle');
    expect(components).toContain('interface DefaultSeo');

    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringMatching(/contentTypes\.d\.ts.*a prettier plugin failed/)
    );
    expect(warn).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringMatching(/components\.d\.ts.*a prettier plugin failed/)
    );
    expect(error).not.toHaveBeenCalled();
  });

  test('reports which definitions were written unformatted', async () => {
    mockPrettierFormat.mockImplementation(async (content: string) => {
      if (content.includes('ApiArticleArticle')) {
        throw new Error('a prettier plugin failed');
      }

      return content;
    });

    const reports = await generate({
      strapi: createStrapi(),
      pwd,
      logger: { silent: true },
      artifacts: { contentTypes: true, components: true },
    });

    expect(reports.contentTypes.formatted).toBe(false);
    expect(reports.components.formatted).toBe(true);
  });

  test('keeps the message of a non-Error formatting failure', async () => {
    mockPrettierFormat.mockRejectedValue({ message: 'plugin failed' });

    await generate({ strapi: createStrapi(), pwd, artifacts: { contentTypes: true } });

    expect(warn).toHaveBeenCalledWith(expect.anything(), expect.stringContaining('plugin failed'));
  });

  test('rejects and writes no file when a generator fails for another reason', async () => {
    mockPrettierFormat.mockImplementation(async (content: string) => content);
    // The second generator fails, so the first one has already run: no file may be saved yet
    const strapi = {
      contentTypes: createStrapi().contentTypes,
      get components(): never {
        throw new Error('invalid schema');
      },
    };

    await expect(
      generate({
        strapi,
        pwd,
        logger: { silent: true },
        artifacts: { contentTypes: true, components: true },
      })
    ).rejects.toThrow(/components.*invalid schema/);

    expect(await fse.pathExists(generatedFile('contentTypes.d.ts'))).toBe(false);
    expect(await fse.pathExists(generatedFile('components.d.ts'))).toBe(false);
  });

  test('rejects when a definitions file cannot be saved, after saving the files before it', async () => {
    mockPrettierFormat.mockImplementation(async (content: string) => content);
    // A directory in place of the file makes writeFile fail with EISDIR
    await fse.ensureDir(generatedFile('components.d.ts'));

    const result = generate({
      strapi: createStrapi(),
      pwd,
      logger: { silent: true },
      artifacts: { contentTypes: true, components: true },
    });

    await expect(result).rejects.toThrow(/Failed to save components types/);
    await expect(result).rejects.toHaveProperty('cause.code', 'EISDIR');
    expect(await fse.readFile(generatedFile('contentTypes.d.ts'), 'utf8')).toContain(
      'interface ApiArticleArticle'
    );
  });
});
