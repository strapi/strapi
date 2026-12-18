import { posix } from 'path';
import tar from 'tar-stream';

import { createBufferedEntryWriter } from '../../../utils/buffered-entry-writer';

/**
 * Create a file path factory for a given path & prefix.
 * Upon being called, the factory will return a file path for a given index
 */
export const createFilePathFactory =
  (type: string) =>
  (fileIndex = 0): string => {
    // always write tar files with posix paths so we have a standard format for paths regardless of system
    return posix.join(
      // "{type}" directory
      type,
      // "${type}_XXXXX.jsonl" file
      `${type}_${String(fileIndex).padStart(5, '0')}.jsonl`
    );
  };

export const createTarEntryStream = (
  archive: tar.Pack,
  pathFactory: (index?: number) => string,
  maxSize = 2.56e8,
  getArchiveError?: () => Error | undefined
) => {
  let fileIndex = 0;

  const writeEntry = (content: string) => {
    fileIndex += 1;
    const name = pathFactory(fileIndex);
    const size = content.length;

    return new Promise<void>((resolve, reject) => {
      const existingError = getArchiveError?.();
      if (existingError) {
        reject(existingError);
        return;
      }

      const closedError = () =>
        getArchiveError?.() ?? new Error('Cannot write a tar entry after the archive has closed');

      let settled = false;
      const settle = (error?: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        archive.off('close', onArchiveClose);
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      };

      // tar-stream 2.2.0 does not call the entry callback when the pack is destroyed. A destroy
      // while this entry waits for drain would leave the promise pending, and the stage would hang.
      const onArchiveClose = () => {
        settle(closedError());
      };
      archive.on('close', onArchiveClose);

      // tar-stream also does not call back when the pack is finalized, and it throws instead
      // of calling back when another entry is still open.
      let entry: unknown;
      try {
        entry = archive.entry({ name, size }, content, (err) => {
          if (err) {
            settle(getArchiveError?.() ?? err);
            return;
          }

          settle();
        });
      } catch (err) {
        settle(getArchiveError?.() ?? (err instanceof Error ? err : new Error(String(err))));
        return;
      }

      if (!entry) {
        settle(closedError());
      }
    });
  };

  return createBufferedEntryWriter({ maxSize, writeEntry });
};
