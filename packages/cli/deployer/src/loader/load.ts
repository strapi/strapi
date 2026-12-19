import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { register } from 'esbuild-register/dist/node';

import { getDeployer } from '../deployer';
import { loadStrapiRecipe } from '../recipes';
import { loadYaml } from './yaml';

export const DEPLOY_FILES = [
  'deploy.ts',
  'deploy.js',
  'deploy.mjs',
  'deploy.cjs',
  'deploy.yaml',
  'deploy.yml',
];

const isYaml = (file: string) => /\.ya?ml$/.test(file);

/**
 * Finds the deploy file: the `--file` option, or the first of DEPLOY_FILES in `cwd`.
 */
export const findDeployFile = (cwd: string, file?: string): string | undefined => {
  if (file) {
    const resolved = path.resolve(cwd, file);
    if (!fs.existsSync(resolved)) {
      throw new Error(`The deploy file ${resolved} does not exist.`);
    }
    return resolved;
  }

  return DEPLOY_FILES.map((name) => path.join(cwd, name)).find((candidate) =>
    fs.existsSync(candidate)
  );
};

const loadScript = (file: string) => {
  const { unregister } = register({
    extensions: ['.ts', '.js', '.mjs', '.cjs'],
    target: 'node22',
  });

  try {
    // createRequire works from both the CommonJS and the ES module build.
    const load = createRequire(file);
    delete load.cache[file];
    load(file);
  } finally {
    unregister();
  }
};

/**
 * Loads a deploy file, or another file that it imports. Each file loads once.
 */
export const loadDeployFile = (file: string) => {
  const deployer = getDeployer();
  const resolved = path.resolve(file);

  if (deployer.imported.has(resolved)) {
    return;
  }

  // The Strapi recipe comes first, so the deploy file overrides its defaults.
  loadStrapiRecipe();
  deployer.imported.add(resolved);

  const previousSource = deployer.currentSource;
  deployer.currentSource = resolved;

  try {
    if (isYaml(resolved)) {
      loadYaml(fs.readFileSync(resolved, 'utf8'), resolved, importFile);
    } else {
      loadScript(resolved);
    }
  } finally {
    deployer.currentSource = previousSource;
  }
};

/**
 * Deployer's `import()`: loads another deploy file, relative to the file that imports it,
 * so a team can split its tasks across files. JavaScript reserves the name `import`.
 */
export function importFile(name: string) {
  if (name.startsWith('recipe/')) {
    throw new Error(
      `The Strapi recipe loads automatically: remove the import of "${name}" from the deploy file.`
    );
  }

  const deployer = getDeployer();
  const base =
    deployer.currentSource && path.isAbsolute(deployer.currentSource)
      ? path.dirname(deployer.currentSource)
      : process.cwd();
  const file = path.resolve(base, name);

  if (!fs.existsSync(file)) {
    throw new Error(`Can not import "${name}": the file ${file} does not exist.`);
  }

  loadDeployFile(file);
}
