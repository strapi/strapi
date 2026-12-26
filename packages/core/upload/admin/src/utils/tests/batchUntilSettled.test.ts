import { batchUntilSettled } from '../batchUntilSettled';

describe('batchUntilSettled', () => {
  it('holds the items until settled, then flushes them together', () => {
    const flush = jest.fn();
    const batch = batchUntilSettled<string>(flush);

    batch.add('a');
    batch.add('b');
    expect(flush).not.toHaveBeenCalled();

    batch.settle();
    expect(flush).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledWith(['a', 'b']);
  });

  it('does not flush when nothing was added', () => {
    const flush = jest.fn();

    batchUntilSettled(flush).settle();

    expect(flush).not.toHaveBeenCalled();
  });

  it('flushes items added after settling one at a time', () => {
    const flush = jest.fn();
    const batch = batchUntilSettled<string>(flush);

    batch.settle();
    batch.add('retried');

    expect(flush).toHaveBeenCalledWith(['retried']);
  });
});
