/**
 * Gathers items reported one at a time while an upload call runs, and hands
 * them to `flush` together once `settle` is called, so a drop of several files
 * gets one notification rather than one per file. Items reported after that,
 * such as a file a Retry uploads later, are flushed as they come.
 */
export const batchUntilSettled = <T>(flush: (items: T[]) => void) => {
  const pending: T[] = [];
  let settled = false;

  const drain = () => {
    if (pending.length > 0) {
      flush(pending.splice(0));
    }
  };

  return {
    add: (item: T) => {
      pending.push(item);

      if (settled) {
        drain();
      }
    },
    settle: () => {
      settled = true;
      drain();
    },
  };
};
