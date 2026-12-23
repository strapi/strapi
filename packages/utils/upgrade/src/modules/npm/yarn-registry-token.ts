import execa from 'execa';

interface YarnCredentials {
  npmAuthToken?: string | null;
  npmAuthIdent?: string | null;
}

const getYarnSetting = async (name: string, cwd: string): Promise<unknown> => {
  try {
    // Yarn prints `********` instead of the secrets without `--no-redacted`
    const { stdout } = await execa('yarn', ['config', 'get', name, '--json', '--no-redacted'], {
      cwd,
      timeout: 10_000,
    });

    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
};

// Yarn Classic answers these commands with a log object, e.g. `{"type":"log","data":"undefined"}`,
// so only keep the values that have the type the setting has in Yarn Berry
const asString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asCredentials = (value: unknown): YarnCredentials | undefined =>
  isPlainObject(value)
    ? { npmAuthToken: asString(value.npmAuthToken), npmAuthIdent: asString(value.npmAuthIdent) }
    : undefined;

const removeTrailingSlash = (url: string): string => url.replace(/\/$/, '');

const toAuthHeader = ({ npmAuthToken, npmAuthIdent }: YarnCredentials): string | undefined => {
  if (npmAuthToken) {
    return `Bearer ${npmAuthToken}`;
  }

  if (npmAuthIdent) {
    // Either `username:password`, or the same already encoded in base64
    const ident = npmAuthIdent.includes(':')
      ? Buffer.from(npmAuthIdent).toString('base64')
      : npmAuthIdent;
    return `Basic ${ident}`;
  }

  return undefined;
};

/**
 * Resolves the `Authorization` header from the settings of Yarn Berry (v2+), which
 * ignores `.npmrc` and keeps its credentials in `.yarnrc.yml`.
 *
 * Like Yarn, an entry of `npmRegistries` wins over the top-level credentials. Those are
 * not tied to a registry, so they are only used for the one Yarn is configured with.
 */
export const getYarnRegistryAuthHeader = async (
  registryUrl: string,
  cwd: string
): Promise<string | undefined> => {
  const registry = removeTrailingSlash(registryUrl);

  const [npmRegistries, npmRegistryServer, npmAuthToken, npmAuthIdent] = await Promise.all([
    getYarnSetting('npmRegistries', cwd),
    getYarnSetting('npmRegistryServer', cwd).then(asString),
    getYarnSetting('npmAuthToken', cwd).then(asString),
    getYarnSetting('npmAuthIdent', cwd).then(asString),
  ]);

  // The protocol is optional in the keys of `npmRegistries`
  const registries = isPlainObject(npmRegistries) ? npmRegistries : {};
  const registryCredentials = asCredentials(
    registries[registry] ?? registries[registry.replace(/^[a-z]+:/, '')]
  );
  if (registryCredentials) {
    return toAuthHeader(registryCredentials);
  }

  if (npmRegistryServer && removeTrailingSlash(npmRegistryServer) === registry) {
    return toAuthHeader({ npmAuthToken, npmAuthIdent });
  }

  return undefined;
};
