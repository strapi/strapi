import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { appPaths, type App } from './generate';
import { MARKER_FILE as APP_MARKER_FILE } from './prepare';

/** Stored in the clone. Like prepareApp's marker, its name must not match `*.env*`. */
const MARKER_FILE = '.tests-clone.json';

/**
 * What a clone is copied from: the template's own marker (the inputs of its generation and admin
 * build, see prepareApp), its `.env`, its package.json, and what the scaffolders write (`src`,
 * `config`). The `.env` gets new secrets on every generation, so a regeneration
 * (`TESTS_REGENERATE=true`) recopies the clones even when the marker stays the same. Not `build`:
 * hashing it is slow, and the marker or the `.env` changes whenever it is rebuilt from other
 * inputs.
 */
const templateFingerprint = (template: App) => {
  const hash = createHash('sha256');
  const files = [APP_MARKER_FILE, '.env', 'package.json'].map((file) =>
    path.join(template.dir, file)
  );
  for (const dir of ['src', 'config']) {
    const root = path.join(template.dir, dir);
    if (fs.existsSync(root)) {
      files.push(
        ...fs
          .readdirSync(root, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => path.join(entry.parentPath, entry.name))
          .sort()
      );
    }
  }
  for (const file of files) {
    hash.update(path.relative(template.dir, file));
    hash.update(fs.existsSync(file) ? fs.readFileSync(file) : '');
  }
  return hash.digest('hex');
};

/**
 * What a clone leaves out: the database and its snapshot (each clone gets its own, see
 * resetDatabase), and the files a server of the template uploaded.
 */
const isCopied = (template: App, source: string) => {
  const relative = path.relative(template.dir, source);
  if (relative === '.tmp' || relative.startsWith(`.tmp${path.sep}`)) {
    return false;
  }
  const uploads = path.join('public', 'uploads');
  return !relative.startsWith(`${uploads}${path.sep}`) || path.basename(relative) === '.gitkeep';
};

/**
 * A copy of a prepared app (generated, admin built, scaffolded) under another name, for suites
 * that run one server per worker on the same app: each server gets its own directory, so its
 * SQLite database, snapshot, uploads and caches are its own. Copy-on-write where the file system
 * supports it (APFS, btrfs), a plain copy elsewhere.
 *
 * The clone is kept when the template didn't change since it was copied: recopying rewrites its
 * `.env`, which makes the VS Code Playwright extension drop the run (see prepareApp). Its
 * database is not reset here: call resetDatabase() before starting it.
 */
export const cloneApp = (template: App, name: string): App => {
  const clone = appPaths(name);
  const fingerprint = templateFingerprint(template);
  const markerFile = path.join(clone.dir, MARKER_FILE);

  let current: string | undefined;
  try {
    current = JSON.parse(fs.readFileSync(markerFile, 'utf8')).template;
  } catch {
    current = undefined;
  }
  if (current === fingerprint) {
    return clone;
  }

  fs.rmSync(clone.dir, { recursive: true, force: true });
  fs.cpSync(template.dir, clone.dir, {
    recursive: true,
    // Keep symlinks as they are: the app has none today, and a relative one stays valid.
    verbatimSymlinks: true,
    mode: fs.constants.COPYFILE_FICLONE,
    filter: (source) => isCopied(template, source),
  });
  // Written last, so an interrupted copy is redone next time.
  fs.writeFileSync(markerFile, `${JSON.stringify({ template: fingerprint }, null, 2)}\n`);

  return clone;
};
