import chalk from 'chalk';

export const Verbosity = {
  Normal: 0,
  /** Shows each command before it runs. */
  Verbose: 1,
  /** Also shows command output. */
  VeryVerbose: 2,
  /** Also shows how the deployer calls ssh and rsync. */
  Debug: 3,
} as const;

export interface OutputOptions {
  verbosity?: number;
  ansi?: boolean;
  write?: (text: string) => void;
  writeError?: (text: string) => void;
}

/**
 * Console output in Deployer's format: `task deploy:info`, then `[host] …` lines.
 */
export class Output {
  verbosity: number;

  private write: (text: string) => void;

  private writeError: (text: string) => void;

  private colors: chalk.Chalk;

  constructor(options: OutputOptions = {}) {
    this.verbosity = options.verbosity ?? Verbosity.Normal;
    this.write = options.write ?? ((text) => process.stdout.write(text));
    this.writeError = options.writeError ?? ((text) => process.stderr.write(text));
    this.colors = new chalk.Instance({ level: options.ansi === false ? 0 : chalk.level });
  }

  get color() {
    return this.colors;
  }

  isVerbose(level: number = Verbosity.Verbose) {
    return this.verbosity >= level;
  }

  line(text = '') {
    this.write(`${text}\n`);
  }

  task(name: string) {
    this.line(`${this.colors.green('task')} ${name}`);
  }

  host(alias: string, text: string) {
    for (const line of text.split('\n')) {
      this.line(`${this.colors.cyan(`[${alias}]`)} ${line}`);
    }
  }

  info(alias: string | undefined, text: string) {
    this.prefixed(alias, `${this.colors.green('info')} ${text}`);
  }

  warning(alias: string | undefined, text: string) {
    this.prefixed(alias, `${this.colors.yellow('warning')} ${text}`);
  }

  writeln(alias: string | undefined, text: string) {
    this.prefixed(alias, text);
  }

  command(alias: string, command: string) {
    if (this.isVerbose(Verbosity.Verbose)) {
      this.host(alias, `${this.colors.yellow('run')} ${command}`);
    }
  }

  commandOutput(alias: string, text: string, force = false) {
    if (force || this.isVerbose(Verbosity.VeryVerbose)) {
      this.host(alias, text);
    }
  }

  debug(text: string) {
    if (this.isVerbose(Verbosity.Debug)) {
      this.line(this.colors.gray(text));
    }
  }

  error(text: string) {
    this.writeError(`${this.colors.red('error')} ${text}\n`);
  }

  private prefixed(alias: string | undefined, text: string) {
    if (alias) {
      this.host(alias, text);
    } else {
      this.line(text);
    }
  }
}
