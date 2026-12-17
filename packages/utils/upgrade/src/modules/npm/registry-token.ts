import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Resolves the `Authorization` header to use when talking to an npm registry,
 * reading the credentials the user has already configured in their `.npmrc`
 * (the same files npm/pnpm read: the project one, then the user one).
 *
 * npm stores per-registry credentials keyed by "nerf dart" — the registry URL
 * stripped of its protocol, e.g. `//registry.example.com/:_authToken=...`. This
 * mirrors that lookup (longest path match first, for registries served under a
 * sub-path) and expands `${ENV_VAR}` and `${ENV_VAR?}` references. Credentials
 * without a registry are ignored, like npm does, so that they are never sent to a
 * registry they were not meant for.
 *
 * Returns `undefined` when no credentials are configured, so requests to public
 * registries stay unauthenticated exactly as before.
 */

const expandEnv = (value: string): string =>
  value.replace(/\$\{([^}?]+)\??\}/g, (_match, name) => process.env[name] ?? '');

const parseNpmrc = (filePath: string): Record<string, string> => {
  const config: Record<string, string> = {};

  let content: string;
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return config;
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    const isComment = line.startsWith('#') || line.startsWith(';');
    const separatorIndex = line.indexOf('=');

    if (line && !isComment && separatorIndex !== -1) {
      const key = line.slice(0, separatorIndex).trim();
      // npm quotes the values that contain a `=`, e.g. base64 credentials
      const value = line
        .slice(separatorIndex + 1)
        .trim()
        .replace(/^(["'])(.*)\1$/, '$2');
      config[key] = value;
    }
  }

  return config;
};

// Build the candidate "nerf dart" keys for a registry URL, from the most
// specific (full path) to the least specific (host only).
const nerfDartCandidates = (registryUrl: string): string[] => {
  const { host, pathname } = new URL(registryUrl);
  const segments = pathname.split('/').filter(Boolean);

  const candidates: string[] = [];
  for (let i = segments.length; i >= 0; i -= 1) {
    const subPath = segments.slice(0, i).join('/');
    candidates.push(`//${host}/${subPath ? `${subPath}/` : ''}`);
  }

  return candidates;
};

// npm lets users move their config file, e.g. `actions/setup-node` does it in CI
const getUserConfigPath = (): string =>
  process.env.npm_config_userconfig ||
  process.env.NPM_CONFIG_USERCONFIG ||
  path.join(os.homedir(), '.npmrc');

export const getRegistryAuthHeader = (registryUrl: string, cwd: string): string | undefined => {
  // The project config overrides the user config
  const config: Record<string, string> = {
    ...parseNpmrc(getUserConfigPath()),
    ...parseNpmrc(path.join(cwd, '.npmrc')),
  };

  // Empty when the setting is missing, or when it references a variable that is not set
  const getSetting = (key: string): string => expandEnv(config[key] ?? '');

  for (const base of nerfDartCandidates(registryUrl)) {
    const authToken = getSetting(`${base}:_authToken`);
    if (authToken) {
      return `Bearer ${authToken}`;
    }

    const auth = getSetting(`${base}:_auth`);
    if (auth) {
      return `Basic ${auth}`;
    }

    const username = getSetting(`${base}:username`);
    const encodedPassword = getSetting(`${base}:_password`);
    if (username && encodedPassword) {
      const password = Buffer.from(encodedPassword, 'base64').toString('utf8');
      return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
    }
  }

  return undefined;
};
