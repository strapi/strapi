import type { Host } from '../host/host';
import { escapeShellArg, splitCommandLine } from '../utils/shell';

const toArray = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.map(String);
  }

  if (typeof value === 'string' && value.trim() !== '') {
    return splitCommandLine(value);
  }

  return [];
};

/**
 * Options passed to the system `ssh` binary for a host, as Deployer does:
 * port, config file, identity file, agent forwarding, ControlMaster multiplexing and extra arguments.
 */
export const buildSshArguments = async (host: Host): Promise<string[]> => {
  const args: string[] = [];
  const port = await host.getPort();
  const configFile = await host.config.getOr<string | undefined>('config_file', undefined);
  const identityFile = await host.config.getOr<string | undefined>('identity_file', undefined);
  const forwardAgent = await host.config.getOr<boolean>('forward_agent', false);
  const multiplexing = await host.config.getOr<boolean>(
    'ssh_multiplexing',
    process.platform !== 'win32'
  );

  if (port) {
    args.push('-p', String(port));
  }

  if (configFile) {
    args.push('-F', configFile);
  }

  if (identityFile) {
    args.push('-i', identityFile);
  }

  if (forwardAgent) {
    args.push('-A');
  }

  if (multiplexing) {
    const controlPath = await host.config.getOr<string>('ssh_control_path', '~/.ssh/%C');
    const persist = await host.config.getOr<string | number>('ssh_control_persist', 60);
    args.push(
      '-o',
      'ControlMaster=auto',
      '-o',
      `ControlPersist=${persist}`,
      '-o',
      `ControlPath=${controlPath}`
    );
  }

  args.push(...toArray(await host.config.getOr<unknown>('ssh_arguments', [])));

  return args;
};

/**
 * The shell that reads commands on stdin. Remote hosts use a login shell, so tools that a
 * profile adds to PATH (nvm, fnm, volta) are found, as with Deployer's `bash -ls`.
 */
export const getShell = async (host: Host): Promise<string[]> => {
  const defaultShell = host.isLocal ? 'bash -s' : 'bash -ls';
  const shell = splitCommandLine(await host.config.getOr<string>('shell', defaultShell));
  const become = await host.config.getOr<string | undefined>('become', undefined);

  // `become` runs the shell as another user through sudo, as Deployer does.
  if (become && become !== (await host.getRemoteUser())) {
    return ['sudo', '-H', '-u', become, ...shell];
  }

  return shell;
};

/**
 * Full `ssh` argument list to run commands on a host through stdin.
 */
export const buildRemoteCommand = async (host: Host): Promise<string[]> => [
  ...(await buildSshArguments(host)),
  await host.connectionString(),
  ...(await getShell(host)),
];

/**
 * `-e` value for rsync, so it connects with the same ssh options.
 */
export const buildRsyncShell = async (host: Host): Promise<string> =>
  ['ssh', ...(await buildSshArguments(host))]
    .map((arg) => (/^[\w./=%@:~-]+$/.test(arg) ? arg : escapeShellArg(arg)))
    .join(' ');

export interface RsyncOptions {
  /** rsync flags, `-azP` by default, as in Deployer. */
  flags?: string;
  /** Extra rsync options, such as `--exclude=node_modules`. */
  options?: string[];
}

/**
 * Arguments for rsync between this machine and a host. `remote` paths are on the host.
 */
export const buildRsyncArguments = async (
  host: Host,
  source: string,
  destination: string,
  direction: 'upload' | 'download',
  options: RsyncOptions = {}
): Promise<string[]> => {
  const flags = options.flags ?? '-azP';
  const args = [...splitCommandLine(flags), ...(options.options ?? [])];

  if (host.isLocal) {
    return [...args, source, destination];
  }

  const connection = await host.connectionString();
  const remote = (path: string) => `${connection}:${path}`;
  args.push('-e', await buildRsyncShell(host));

  return direction === 'upload'
    ? [...args, source, remote(destination)]
    : [...args, remote(source), destination];
};
