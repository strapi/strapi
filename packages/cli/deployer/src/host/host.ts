import { Config } from '../config/config';

export type Labels = Record<string, string>;

/**
 * A server to deploy to. All settings are config options on the host's own config layer,
 * so `host.set('deploy_path', …)` and `setDeployPath(…)` do the same thing, as in Deployer.
 */
export class Host {
  readonly config: Config;

  readonly alias: string;

  constructor(alias: string, globalConfig: Config) {
    this.alias = alias;
    this.config = new Config(globalConfig);
    this.config.set('alias', alias);
    this.config.set('hostname', alias);
  }

  get isLocal() {
    return false;
  }

  set(key: string, value: unknown) {
    this.config.set(key, value);
    return this;
  }

  add(key: string, value: unknown[] | Record<string, unknown>) {
    this.config.addSync(key, value);
    return this;
  }

  get<T = unknown>(key: string, ...rest: [defaultValue?: T]): Promise<T> {
    return this.config.get<T>(key, ...rest);
  }

  has(key: string) {
    return this.config.has(key);
  }

  setHostname(hostname: string) {
    return this.set('hostname', hostname);
  }

  getHostname(): Promise<string> {
    return this.get<string>('hostname');
  }

  setRemoteUser(user: string) {
    return this.set('remote_user', user);
  }

  getRemoteUser(): Promise<string | undefined> {
    return this.config.getOr<string | undefined>('remote_user', undefined);
  }

  setPort(port: number) {
    return this.set('port', port);
  }

  getPort(): Promise<number | undefined> {
    return this.config.getOr<number | undefined>('port', undefined);
  }

  setConfigFile(file: string) {
    return this.set('config_file', file);
  }

  setIdentityFile(file: string) {
    return this.set('identity_file', file);
  }

  setForwardAgent(forward: boolean) {
    return this.set('forward_agent', forward);
  }

  setSshMultiplexing(enabled: boolean) {
    return this.set('ssh_multiplexing', enabled);
  }

  setSshControlPath(path: string) {
    return this.set('ssh_control_path', path);
  }

  setSshArguments(args: string[]) {
    return this.set('ssh_arguments', args);
  }

  addSshOption(option: string, value: string | number) {
    return this.add('ssh_arguments', ['-o', `${option}=${value}`]);
  }

  /**
   * Runs the commands on this host as another user, through `sudo -H -u <user>`.
   */
  setBecome(user: string) {
    return this.set('become', user);
  }

  setShell(shell: string) {
    return this.set('shell', shell);
  }

  setDeployPath(path: string) {
    return this.set('deploy_path', path);
  }

  getDeployPath(): Promise<string> {
    return this.get<string>('deploy_path');
  }

  setLabels(labels: Labels) {
    return this.set('labels', labels);
  }

  addLabels(labels: Labels) {
    return this.add('labels', labels);
  }

  /**
   * Labels used by selectors. Labels are plain values: a lazy `labels` option is ignored.
   */
  getLabels(): Labels {
    const raw = this.config.getRaw('labels');
    const labels = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Labels) : {};
    return { ...labels, alias: this.alias };
  }

  /**
   * `user@hostname`, or the hostname alone when no remote user is set.
   */
  async connectionString(): Promise<string> {
    const user = await this.getRemoteUser();
    const hostname = await this.getHostname();

    return user ? `${user}@${hostname}` : hostname;
  }

  toString() {
    return this.alias;
  }
}

/**
 * Runs commands on this machine instead of over SSH.
 */
export class Localhost extends Host {
  get isLocal() {
    return true;
  }

  async connectionString(): Promise<string> {
    return 'localhost';
  }
}
