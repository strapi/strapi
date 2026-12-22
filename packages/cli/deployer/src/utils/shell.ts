/**
 * Quotes a value for a POSIX shell, like PHP's `escapeshellarg`.
 */
export const escapeShellArg = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * Splits a command line such as `bash -ls` into words. Handles single and double quotes.
 */
export const splitCommandLine = (line: string): string[] => {
  const words: string[] = [];
  let current = '';
  let quote: '"' | "'" | undefined;
  let hasWord = false;

  for (const char of line) {
    if (quote) {
      if (char === quote) {
        quote = undefined;
      } else {
        current += char;
      }
    } else if (char === '"' || char === "'") {
      quote = char;
      hasWord = true;
    } else if (/\s/.test(char)) {
      if (hasWord) {
        words.push(current);
        current = '';
        hasWord = false;
      }
    } else {
      current += char;
      hasWord = true;
    }
  }

  if (hasWord) {
    words.push(current);
  }

  return words;
};
