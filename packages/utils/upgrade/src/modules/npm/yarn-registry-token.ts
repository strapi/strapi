import execa from 'execa';

interface YarnCredentials {
  npmAuthToken?: string | null;
  npmAuthIdent?: string | null;
}

const getYarnSetting = async <T>(name: string): Promise<T | undefined> => {
  try {
    // Yarn prints `********` instead of the secrets without `--no-redacted`
    const { stdout } = await execa('yarn', ['config', 'get', name, '--json', '--no-redacted'], {
      timeout: 10_000,
    });

    return JSON.parse(stdout) ?? undefined;
  } catch {
    return undefined;
  }
};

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
  registryUrl: string
): Promise<string | undefined> => {
  const registry = removeTrailingSlash(registryUrl);

  const [npmRegistries, npmRegistryServer, npmAuthToken, npmAuthIdent] = await Promise.all([
    getYarnSetting<Record<string, YarnCredentials>>('npmRegistries'),
    getYarnSetting<string>('npmRegistryServer'),
    getYarnSetting<string>('npmAuthToken'),
    getYarnSetting<string>('npmAuthIdent'),
  ]);

  // The protocol is optional in the keys of `npmRegistries`
  const registryCredentials =
    npmRegistries?.[registry] ?? npmRegistries?.[registry.replace(/^[a-z]+:/, '')];
  if (registryCredentials) {
    return toAuthHeader(registryCredentials);
  }

  if (npmRegistryServer && removeTrailingSlash(npmRegistryServer) === registry) {
    return toAuthHeader({ npmAuthToken, npmAuthIdent });
  }

  return undefined;
};
