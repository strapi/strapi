import { USAGE_COUNT_MAX_FILES, USAGE_COUNT_MAX_FOLDERS } from '../../../../constants';
import { validateFindUsageCountsBody } from '../asset-references';

const idsOfLength = (length: number) => Array.from({ length }, (_, index) => index + 1);

describe('validateFindUsageCountsBody', () => {
  it('defaults to an empty selection', () => {
    expect(validateFindUsageCountsBody({})).toEqual({ fileIds: [], folderIds: [] });
  });

  it('accepts numeric strings and drops duplicates, whatever their type', () => {
    expect(validateFindUsageCountsBody({ fileIds: ['42', 42, 7], folderIds: ['3'] })).toEqual({
      fileIds: [42, 7],
      folderIds: [3],
    });
  });

  it.each(['abc', '', '1.5', '-1', 0, 1.5, true, null, [1]])('rejects the id %j', (id) => {
    expect(() => validateFindUsageCountsBody({ fileIds: [id] })).toThrow();
    expect(() => validateFindUsageCountsBody({ folderIds: [id] })).toThrow();
  });

  it('accepts a selection within the limits', () => {
    const selection = {
      fileIds: idsOfLength(USAGE_COUNT_MAX_FILES),
      folderIds: idsOfLength(USAGE_COUNT_MAX_FOLDERS),
    };

    expect(validateFindUsageCountsBody(selection)).toEqual(selection);
  });

  it('rejects a selection above the limits', () => {
    expect(() =>
      validateFindUsageCountsBody({ fileIds: idsOfLength(USAGE_COUNT_MAX_FILES + 1) })
    ).toThrow();
    expect(() =>
      validateFindUsageCountsBody({ folderIds: idsOfLength(USAGE_COUNT_MAX_FOLDERS + 1) })
    ).toThrow();
  });
});
