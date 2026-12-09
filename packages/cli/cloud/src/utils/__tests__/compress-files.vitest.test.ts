import path from 'path';
import os from 'os';
import * as fse from 'fs-extra';
import { list } from 'tar';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { compressFilesToTar, isIgnoredFile } from '../compress-files';

describe('isIgnoredFile', () => {
  const folderPath = os.tmpdir(); // We are using the system's directory path for simulating a real path
  it('should correctly handle various ignore patterns', () => {
    const allFiles = [
      path.join(folderPath, 'file1.txt'),
      path.join(folderPath, 'file2.txt'),
      path.join(folderPath, 'node_modules', 'file3.js'),
      path.join(folderPath, '.git', 'file4.js'),
      path.join(folderPath, 'dist', 'file5.js'),
      path.join(folderPath, 'public', 'uploads', '.gitkeep'),
      path.join(folderPath, 'src', 'secret', 'file6.js'),
      path.join(folderPath, 'src', 'secret', 'keep.me'),
      path.join(folderPath, 'test', 'file7.test.ts'),
    ];
    const ignorePatterns = [
      '**/node_modules/**',
      '**/.git/**',
      '**/dist/**',
      '!public/uploads/.gitkeep',
      '!**/*.test.ts',
      '**/src/secret/**',
      '!**/src/secret/keep.me',
    ];
    const result = allFiles.filter((file) => !isIgnoredFile(folderPath, file, ignorePatterns));
    expect(result).toEqual([
      path.join(folderPath, 'file1.txt'),
      path.join(folderPath, 'file2.txt'),
      path.join(folderPath, 'public', 'uploads', '.gitkeep'),
      path.join(folderPath, 'src', 'secret', 'keep.me'),
      path.join(folderPath, 'test', 'file7.test.ts'),
    ]);
  });
});

describe('compressFilesToTar', () => {
  let projectDir: string;
  let storageDir: string;
  let previousCwd: string;

  beforeEach(async () => {
    previousCwd = process.cwd();
    // realpath: the deploy command passes path.resolve(process.cwd()), which has no symlink
    projectDir = await fse.realpath(await fse.mkdtemp(path.join(os.tmpdir(), 'cloud-project-')));
    storageDir = await fse.mkdtemp(path.join(os.tmpdir(), 'cloud-storage-'));

    const files: Record<string, string> = {
      'package.json': '{"name":"project"}',
      'src/index.ts': 'export default {};',
      'config/server.ts': 'export default {};',
      'public/uploads/.gitkeep': '',
      'public/uploads/photo.jpg': 'jpeg',
      'node_modules/dep/index.js': 'module.exports = {};',
      'dist/build.js': 'built',
      '.env': 'SECRET=1',
      '.gitignore': '.env\n# comment\n',
    };
    for (const [file, content] of Object.entries(files)) {
      await fse.outputFile(path.join(projectDir, file), content);
    }

    // The deploy command compresses the current working directory
    process.chdir(projectDir);
  });

  afterEach(async () => {
    process.chdir(previousCwd);
    await fse.remove(projectDir);
    await fse.remove(storageDir);
  });

  it('writes a gzip archive with the project files that are not ignored', async () => {
    await compressFilesToTar(storageDir, projectDir, 'project.tar.gz');

    const archivePath = path.join(storageDir, 'project.tar.gz');
    const archive = await fse.readFile(archivePath);
    // gzip magic number
    expect([...archive.subarray(0, 2)]).toEqual([0x1f, 0x8b]);

    const entries: Array<{ path: string; type: string; content: string }> = [];
    await list({
      file: archivePath,
      async onEntry(entry) {
        entries.push({ path: entry.path, type: entry.type, content: await entry.text() });
      },
    });

    expect(entries.map(({ path: entryPath }) => entryPath).sort()).toEqual([
      'config/server.ts',
      'package.json',
      'public/uploads/.gitkeep',
      'src/index.ts',
    ]);
    expect(entries.every(({ type }) => type === 'File')).toBe(true);
    expect(entries.find(({ path: entryPath }) => entryPath === 'package.json')?.content).toBe(
      '{"name":"project"}'
    );
  });
});
