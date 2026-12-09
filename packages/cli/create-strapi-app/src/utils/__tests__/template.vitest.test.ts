import os from 'node:os';
import path from 'node:path';
import fse from 'fs-extra';
import { create, list, WriteEntry } from 'tar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { copyTemplate } from '../template';

import type { Scope } from '../../types';

// A GitHub tarball has one top folder: <owner>-<repo>-<sha>/
const TOP = 'owner-repo-0123abc';

const file = (entryPath: string, content: string) =>
  new WriteEntry({ path: entryPath, mode: 0o644 }, content);

const createTarball = async (gzip: boolean) => {
  const stream = create({ gzip, preservePaths: true }, [
    new WriteEntry({ path: `${TOP}/`, type: 'Directory', mode: 0o755 }),
    file(`${TOP}/README.md`, 'repo readme'),
    file(`${TOP}/templates/blog/package.json`, '{"name":"blog"}'),
    file(`${TOP}/templates/blog/src/index.ts`, 'export default {};'),
    file(`${TOP}/templates/other/package.json`, '{"name":"other"}'),
    // Entries that try to write outside of the project folder
    file(`${TOP}/templates/blog/../../../../escape.txt`, 'escaped'),
    new WriteEntry({
      path: `${TOP}/templates/blog/outside`,
      type: 'SymbolicLink',
      linkpath: '../../../../../../..',
    }),
  ]);

  return new Uint8Array(await new Response(stream).arrayBuffer());
};

const listFiles = async (dir: string, base = dir): Promise<string[]> => {
  const files: string[] = [];
  for (const name of await fse.readdir(dir)) {
    const fullPath = path.join(dir, name);
    const stat = await fse.lstat(fullPath);
    if (stat.isDirectory()) {
      files.push(...(await listFiles(fullPath, base)));
    } else {
      files.push(path.relative(base, fullPath).split(path.sep).join('/'));
    }
  }
  return files.sort();
};

describe('copyTemplate with a GitHub template', () => {
  let tmpDir: string;
  let rootPath: string;
  let tarballUrls: string[];

  const stubGithub = (tarball: Uint8Array<ArrayBuffer>) => {
    tarballUrls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'HEAD') {
          return new Response(null, { status: 200 });
        }
        tarballUrls.push(url);
        return new Response(tarball);
      })
    );
  };

  beforeEach(async () => {
    tmpDir = await fse.mkdtemp(path.join(os.tmpdir(), 'csa-template-'));
    rootPath = path.join(tmpDir, 'nested', 'project');
    await fse.ensureDir(rootPath);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await fse.remove(tmpDir);
  });

  it('extracts the whole repository without its top folder', async () => {
    stubGithub(await createTarball(false));

    await copyTemplate({ template: 'owner/repo' } as Scope, rootPath);

    expect(tarballUrls).toEqual(['https://api.github.com/repos/owner/repo/tarball']);
    expect(await listFiles(rootPath)).toEqual([
      'README.md',
      'templates/blog/package.json',
      'templates/blog/src/index.ts',
      'templates/other/package.json',
    ]);
    expect(await fse.readFile(path.join(rootPath, 'README.md'), 'utf8')).toBe('repo readme');
  });

  it('extracts only the sub path of a gzip tarball, without the sub path', async () => {
    stubGithub(await createTarball(true));

    await copyTemplate(
      { template: 'owner/repo/templates/blog', templateBranch: 'main' } as Scope,
      rootPath
    );

    expect(tarballUrls).toEqual(['https://api.github.com/repos/owner/repo/tarball/main']);
    expect(await listFiles(rootPath)).toEqual(['package.json', 'src/index.ts']);
    expect(await fse.readFile(path.join(rootPath, 'package.json'), 'utf8')).toBe('{"name":"blog"}');
  });

  it('does not write outside of the project folder', async () => {
    const tarball = await createTarball(false);
    const entryPaths: string[] = [];
    await list({ input: tarball, onEntry: (entry) => entryPaths.push(entry.path) });
    // The archive does hold the entries that try to escape
    expect(entryPaths).toEqual(
      expect.arrayContaining([
        `${TOP}/templates/blog/../../../../escape.txt`,
        `${TOP}/templates/blog/outside`,
      ])
    );
    stubGithub(tarball);

    await copyTemplate({ template: 'owner/repo/templates/blog' } as Scope, rootPath);

    expect(await listFiles(tmpDir)).toEqual([
      'nested/project/package.json',
      'nested/project/src/index.ts',
    ]);
    expect(await fse.pathExists(path.join(rootPath, 'outside'))).toBe(false);
  });
});
