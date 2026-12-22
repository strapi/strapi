import readline from 'node:readline';

let queue: Promise<unknown> = Promise.resolve();

/**
 * Runs prompts one at a time, so questions from hosts that run in parallel do not mix.
 */
const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = queue.then(fn, fn);
  queue = next.catch(() => undefined);
  return next;
};

export interface PromptOptions {
  hidden?: boolean;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

/**
 * Reads one line from the terminal. With `hidden`, the answer is not shown, for passwords.
 */
export const readLine = (question: string, options: PromptOptions = {}): Promise<string> =>
  serialize(
    () =>
      new Promise<string>((resolve) => {
        const output = options.output ?? process.stdout;
        const rl = readline.createInterface({
          input: options.input ?? process.stdin,
          output,
          terminal: true,
        });

        if (options.hidden) {
          const writable = rl as unknown as { _writeToOutput: (text: string) => void };
          let shownQuestion = false;
          writable._writeToOutput = (text: string) => {
            // Show the question once, then hide every typed character.
            if (!shownQuestion) {
              shownQuestion = true;
              output.write(text);
            } else if (text.includes('\n')) {
              output.write('\n');
            }
          };
        }

        rl.question(question, (answer) => {
          rl.close();
          resolve(answer);
        });
      })
  );
