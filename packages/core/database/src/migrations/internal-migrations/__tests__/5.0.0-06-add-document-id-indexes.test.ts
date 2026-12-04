import type { Transaction } from '../../../connection';

import { addDocumentIdIndexes } from '../5.0.0-06-add-document-id-indexes';

describe('addDocumentIdIndexes migration', () => {
  it('is a no-op (indexes are owned by schema sync / model metadata)', async () => {
    const execute = jest.fn();
    const trx = { execute } as unknown as Transaction;
    const db = {} as any;

    await expect(addDocumentIdIndexes.up(trx, db)).resolves.toBeUndefined();
    expect(execute).not.toHaveBeenCalled();
  });
});
