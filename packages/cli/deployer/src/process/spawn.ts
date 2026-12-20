import { spawn, type ChildProcess } from 'node:child_process';

export interface SpawnOptions {
  /** Text written to the process stdin, which is then closed. */
  input?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Seconds before the process is killed. Null or 0 means no limit. */
  timeout?: number | null;
  /** Seconds without output before the process is killed. Null or 0 means no limit. */
  idleTimeout?: number | null;
  /** Called with each complete line of stdout or stderr. */
  onLine?: (line: string, stream: 'stdout' | 'stderr') => void;
}

export interface SpawnResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

// On POSIX each command runs in its own process group, so a timeout can stop the programs the
// command started too. Those groups do not get the terminal's Ctrl+C, so they are stopped when
// the CLI exits.
const useProcessGroup = process.platform !== 'win32';
const runningGroups = new Set<number>();
let exitHandlerAdded = false;

const killTree = (child: ChildProcess, signal: NodeJS.Signals) => {
  if (useProcessGroup && child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // The group is gone: fall back to the process itself.
    }
  }
  child.kill(signal);
};

const signalGroups = (signal: NodeJS.Signals) => {
  for (const group of runningGroups) {
    try {
      process.kill(-group, signal);
    } catch {
      // Already stopped.
    }
  }
};

const EXIT_CODES: Partial<Record<NodeJS.Signals, number>> = {
  SIGINT: 130,
  SIGTERM: 143,
  SIGHUP: 129,
};

const trackGroup = (pid: number | undefined) => {
  if (!useProcessGroup || pid === undefined) {
    return;
  }
  runningGroups.add(pid);
  if (!exitHandlerAdded) {
    exitHandlerAdded = true;
    process.on('exit', () => signalGroups('SIGTERM'));
    for (const [signal, code] of Object.entries(EXIT_CODES) as [NodeJS.Signals, number][]) {
      process.once(signal, () => {
        signalGroups(signal);
        process.exit(code);
      });
    }
  }
};

/**
 * Runs a program and collects its output. Never throws for a non-zero exit code:
 * the caller decides what a failure means.
 */
export const spawnProcess = (
  file: string,
  args: string[],
  options: SpawnOptions = {}
): Promise<SpawnResult> =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: useProcessGroup,
    });
    trackGroup(child.pid);

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const buffers = { stdout: '', stderr: '' };

    let timer: NodeJS.Timeout | undefined;
    let idleTimer: NodeJS.Timeout | undefined;

    const kill = () => {
      timedOut = true;
      killTree(child, 'SIGTERM');
      setTimeout(() => killTree(child, 'SIGKILL'), 2000).unref();
    };

    const resetIdle = () => {
      if (!options.idleTimeout) {
        return;
      }
      if (idleTimer) {
        clearTimeout(idleTimer);
      }
      idleTimer = setTimeout(kill, options.idleTimeout * 1000);
    };

    if (options.timeout) {
      timer = setTimeout(kill, options.timeout * 1000);
    }
    resetIdle();

    const onData = (stream: 'stdout' | 'stderr') => (chunk: Buffer) => {
      const text = chunk.toString();
      if (stream === 'stdout') {
        stdout += text;
      } else {
        stderr += text;
      }
      resetIdle();

      if (options.onLine) {
        buffers[stream] += text;
        const lines = buffers[stream].split('\n');
        buffers[stream] = lines.pop() ?? '';
        for (const line of lines) {
          options.onLine(line.replace(/\r$/, ''), stream);
        }
      }
    };

    child.stdout.on('data', onData('stdout'));
    child.stderr.on('data', onData('stderr'));

    child.on('error', (error) => {
      if (child.pid !== undefined) runningGroups.delete(child.pid);
      if (timer) clearTimeout(timer);
      if (idleTimer) clearTimeout(idleTimer);
      reject(error);
    });

    child.on('close', (exitCode) => {
      if (child.pid !== undefined) runningGroups.delete(child.pid);
      if (timer) clearTimeout(timer);
      if (idleTimer) clearTimeout(idleTimer);

      if (options.onLine) {
        for (const stream of ['stdout', 'stderr'] as const) {
          if (buffers[stream]) {
            options.onLine(buffers[stream], stream);
          }
        }
      }

      resolve({ exitCode, stdout, stderr, timedOut });
    });

    // A process that exits before reading stdin makes the write fail with EPIPE: ignore it.
    child.stdin.on('error', () => {});
    if (options.input !== undefined) {
      child.stdin.end(options.input);
    } else {
      child.stdin.end();
    }
  });
