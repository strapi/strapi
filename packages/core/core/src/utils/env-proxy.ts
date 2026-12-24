/**
 * The proxy Node's fetch uses for a request when its own proxy support is on (NODE_USE_ENV_PROXY=1
 * or --use-env-proxy). Follows the rules of undici's EnvHttpProxyAgent, which Node uses: the proxy
 * set for the URL's scheme, unless NO_PROXY matches its host and port.
 */

const DEFAULT_PORTS: Record<string, number> = { 'http:': 80, 'https:': 443 };

interface NoProxyEntry {
  hostname: string;
  port: number;
  wildcard: boolean;
}

/**
 * Whether Node's fetch sends requests through the HTTP_PROXY and HTTPS_PROXY environment variables
 */
export const isNodeEnvProxyOn = (env = process.env, execArgv = process.execArgv) => {
  const flags = [...execArgv, ...(env.NODE_OPTIONS ?? '').split(/\s+/)];

  return env.NODE_USE_ENV_PROXY === '1' || flags.includes('--use-env-proxy');
};

const parseNoProxy = (value: string): NoProxyEntry[] =>
  value
    .split(/[,\s]/)
    .filter(Boolean)
    .map((entry) => {
      let hostname: string;
      let port = 0;
      const ipv6WithPort = entry.match(/^\[(.+)\]:(\d+)$/);

      if (ipv6WithPort) {
        [, hostname] = ipv6WithPort;
        port = Number.parseInt(ipv6WithPort[2], 10);
      } else {
        const unbracketed = entry.replace(/^\[(.+)\]$/, '$1');
        const colonCount = (unbracketed.match(/:/g) ?? []).length;
        const parsed = colonCount === 1 ? unbracketed.match(/^(.+):(\d+)$/) : null;
        hostname = parsed ? parsed[1] : unbracketed;
        port = parsed ? Number.parseInt(parsed[2], 10) : 0;
      }

      return {
        hostname: hostname
          .replace(/^\*?\./, '')
          .replace(/^(.+)\.$/, '$1')
          .toLowerCase(),
        port,
        wildcard: entry.startsWith('*'),
      };
    });

const shouldProxy = (hostname: string, port: number, entries: NoProxyEntry[]) =>
  entries.every((entry) => {
    if (entry.port && entry.port !== port) {
      return true;
    }

    if (entry.hostname === '*') {
      return false;
    }

    if (!entry.wildcard && hostname === entry.hostname) {
      return false;
    }

    return !hostname.endsWith(`.${entry.hostname}`);
  });

/**
 * The proxy URL a request to `url` goes through with Node's proxy support, or undefined when it
 * connects directly: the support is off, no proxy is set for the scheme, or NO_PROXY matches.
 */
export const getNodeEnvProxy = (
  url: URL,
  env: NodeJS.ProcessEnv = process.env,
  execArgv: string[] = process.execArgv
): string | undefined => {
  if (!isNodeEnvProxyOn(env, execArgv)) {
    return undefined;
  }

  // An empty variable counts as set when picking between the two spellings, but not as a proxy
  const httpProxy = env.http_proxy ?? env.HTTP_PROXY;
  const httpsProxy = (env.https_proxy ?? env.HTTPS_PROXY) || httpProxy;
  const proxy = url.protocol === 'https:' ? httpsProxy : httpProxy;

  if (!proxy) {
    return undefined;
  }

  let hostname = url.hostname.replace(/^\[(.+)\]$/, '$1').toLowerCase();

  if (hostname.length > 1 && hostname.endsWith('.')) {
    hostname = hostname.slice(0, -1);
  }

  const port = Number.parseInt(url.port, 10) || DEFAULT_PORTS[url.protocol] || 0;
  const noProxy = parseNoProxy(env.no_proxy ?? env.NO_PROXY ?? '');

  return shouldProxy(hostname, port, noProxy) ? proxy : undefined;
};
