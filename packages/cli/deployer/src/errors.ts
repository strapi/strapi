/**
 * Thrown by a task to stop the run with an error, without running the fail hooks.
 * Deployer uses this for a deploy lock held by someone else: running `deploy:failed`
 * would then remove a lock that belongs to another deploy.
 */
export class GracefulShutdownError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GracefulShutdownError';
  }
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface RunErrorDetails {
  host: string;
  command: string;
  exitCode: number | null;
  output: string;
  errorOutput: string;
  timedOut?: boolean;
}

/**
 * A command exited with a non-zero code, timed out, or the connection failed.
 */
export class RunError extends Error {
  host: string;

  command: string;

  exitCode: number | null;

  output: string;

  errorOutput: string;

  timedOut: boolean;

  constructor(details: RunErrorDetails) {
    const reason = details.timedOut
      ? 'timed out'
      : `exited with code ${details.exitCode === null ? 'unknown' : details.exitCode}`;
    const lastOutput = details.errorOutput.trim() || details.output.trim();
    super(
      `[${details.host}] The command "${details.command}" ${reason}.${lastOutput ? `\n${lastOutput}` : ''}`
    );
    this.name = 'RunError';
    this.host = details.host;
    this.command = details.command;
    this.exitCode = details.exitCode;
    this.output = details.output;
    this.errorOutput = details.errorOutput;
    this.timedOut = details.timedOut ?? false;
  }
}
