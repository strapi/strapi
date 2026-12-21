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
 * The folders of an app that its server writes when the Content-Type Builder saves a schema:
 * - `src`: the content types and components (`schema.json`), and the controllers, routes and
 *   services of a new content type;
 * - `database/migrations`: the migration a renamed field gets when its data is preserved. Left
 *   there, it would run again on the next boot, on a database that has the old column again.
 */
export const SCHEMA_DIRS = ['src', path.join('database', 'migrations')];

const listFiles = (root: string) =>
  fs.existsSync(root)
    ? fs
        .readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
    : [];

const sameFile = (a: string, b: string) => {
  const statA = fs.statSync(a);
  const statB = fs.statSync(b);
  return statA.size === statB.size && fs.readFileSync(a).equals(fs.readFileSync(b));
};

interface FileChange {
  /** Relative to the app: `src/api/cat/content-types/cat/schema.json`. */
  file: string;
  /** `changed`: missing from the clone or different. `extra`: not in the template. */
  kind: 'changed' | 'extra';
}

const schemaChanges = (template: App, clone: App): FileChange[] => {
  const changes: FileChange[] = [];
  for (const dir of SCHEMA_DIRS) {
    const from = path.join(template.dir, dir);
    const to = path.join(clone.dir, dir);
    const expected = new Set(listFiles(from));

    for (const file of listFiles(to)) {
      if (!expected.has(file)) {
        changes.push({ file: path.join(dir, file), kind: 'extra' });
      }
    }
    for (const file of expected) {
      const target = path.join(to, file);
      if (!fs.existsSync(target) || !sameFile(path.join(from, file), target)) {
        changes.push({ file: path.join(dir, file), kind: 'changed' });
      }
    }
  }
  return changes;
};

/**
 * The files of a clone's schema folders (`SCHEMA_DIRS`) that differ from its template: changed,
 * missing or extra, relative to the app. Empty when the clone has the template's schema.
 */
export const changedAppFiles = (template: App, clone: App): string[] =>
  schemaChanges(template, clone).map(({ file }) => file);

/**
 * Put the schema folders of a clone (`SCHEMA_DIRS`) back as they are in its template: copy the
 * files that differ or are missing, delete the ones the template doesn't have, and the folders
 * they leave empty. Files that are the same are not touched, so a clone nothing changed costs a
 * read of its `src` (a few ms) and no write. Returns the paths it changed, relative to the app.
 *
 * Run it while no server runs on the clone: `strapi develop` restarts on each file it sees
 * change.
 */
export const restoreAppFiles = (template: App, clone: App): string[] => {
  const changes = schemaChanges(template, clone);

  for (const { file, kind } of changes) {
    const target = path.join(clone.dir, file);
    if (kind === 'extra') {
      fs.rmSync(target);
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(template.dir, file), target);
    }
  }

  // Folders a new content type or component left behind, deepest first.
  for (const dir of SCHEMA_DIRS) {
    const root = path.join(clone.dir, dir);
    if (!fs.existsSync(root)) {
      continue;
    }
    const folders = fs
      .readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .sort((a, b) => b.length - a.length);
    for (const folder of folders) {
      const inTemplate = fs.existsSync(path.join(template.dir, path.relative(clone.dir, folder)));
      if (!inTemplate && fs.readdirSync(folder).length === 0) {
        fs.rmdirSync(folder);
      }
    }
  }

  return changes.map(({ file }) => file);
};

/**
 * A copy of a prepared app (generated, admin built, scaffolded) under another name, for suites
 * that run one server per worker on the same app: each server gets its own directory, so its
 * SQLite database, snapshot, uploads and caches are its own. Copy-on-write where the file system
 * supports it (APFS, btrfs), a plain copy elsewhere.
 *
 * The clone is kept when the template didn't change since it was copied: recopying rewrites its
 * `.env`, which makes the VS Code Playwright extension drop the run (see prepareApp). A kept clone
 * gets its schema folders back from the template (restoreAppFiles): a run stopped in the middle of
 * a test that changed the schema leaves them changed, and the template's fingerprint can't see
 * that. Its database is not reset here: call resetDatabase() before starting it.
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
    restoreAppFiles(template, clone);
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
