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

// Parse a value like npm's `ini` parser does: a value quoted as a whole is kept as is, otherwise the
// value stops at the first `;` or `#` (an inline comment), and `\;`, `\#` and `\\` are unescaped.
// So `"abc" # comment` keeps its quotes, as it does in npm.
const parseValue = (raw: string): string => {
  const value = raw.trim();
  if (/^(["']).*\1$/.test(value)) {
    return value.slice(1, -1);
  }

  let result = '';
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    const next = value[i + 1];
    if (char === '\\' && next !== undefined && ';#\\'.includes(next)) {
      result += next;
      i += 1;
    } else if (char === ';' || char === '#') {
      break;
    } else {
      result += char;
    }
  }

  return result.trim();
};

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
      config[key] = parseValue(line.slice(separatorIndex + 1));
    }
  }

  return config;
};

// Build the candidate "nerf dart" keys for a registry URL, from the most
// specific (full path) to the least specific (host only). Each one is also tried
// without its trailing slash, as in `//registry.example.com:_authToken=...`.
const nerfDartCandidates = (registryUrl: string): string[] => {
  const { host, pathname } = new URL(registryUrl);
  const segments = pathname.split('/').filter(Boolean);

  const candidates: string[] = [];
  for (let i = segments.length; i >= 0; i -= 1) {
    const subPath = segments.slice(0, i).join('/');
    const candidate = `//${host}/${subPath ? `${subPath}/` : ''}`;
    candidates.push(candidate, candidate.slice(0, -1));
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
