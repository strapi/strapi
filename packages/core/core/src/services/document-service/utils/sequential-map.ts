/**
 * Maps `items` one at a time, in order. Use it when every mapper runs queries on one shared
 * transaction connection: a second query started on a busy connection is not safe, so parallel
 * `Promise.all` is not an option there.
 */
export const mapSequentially = async <TItem, TResult>(
  items: readonly TItem[],
  mapper: (item: TItem) => Promise<TResult>
): Promise<TResult[]> => {
  const results: TResult[] = [];

  for (const item of items) {
    results.push(await mapper(item));
  }

  return results;
};
