import { act, renderHook } from '@tests/utils';

import { useDocumentActionConfirm } from '../useDocumentActionConfirm';

const deferredConfirmation = () => {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return { promise, resolve, reject };
};

/** Starts a confirmation without waiting for it, and renders the state it sets. */
const startConfirmation = (confirm: () => Promise<void>) => {
  let confirmation!: Promise<void>;
  act(() => {
    confirmation = confirm();
  });
  return confirmation;
};

describe('useDocumentActionConfirm', () => {
  it('confirms once and closes after a successful action', async () => {
    const onConfirm = jest.fn().mockResolvedValue(undefined);
    const onClose = jest.fn();
    const { result } = renderHook(() =>
      useDocumentActionConfirm({ onConfirm, onClose, isOpen: true })
    );

    await act(() => result.current.handleConfirm());

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stays open and allows another confirmation when the action resolves to false', async () => {
    const onConfirm = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(undefined);
    const onClose = jest.fn();
    const { result } = renderHook(() =>
      useDocumentActionConfirm({ onConfirm, onClose, isOpen: true })
    );

    await act(() => result.current.handleConfirm());

    expect(onClose).not.toHaveBeenCalled();
    expect(result.current.isPending).toBe(false);

    await act(() => result.current.handleConfirm());

    expect(onConfirm).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores synchronous repeated confirmations before a rerender', async () => {
    const onConfirm = jest.fn().mockResolvedValue(undefined);
    const onClose = jest.fn();
    const { result } = renderHook(() =>
      useDocumentActionConfirm({ onConfirm, onClose, isOpen: true })
    );
    const { handleConfirm } = result.current;

    let firstConfirmation!: Promise<void>;
    let secondConfirmation!: Promise<void>;
    act(() => {
      firstConfirmation = handleConfirm();
      secondConfirmation = handleConfirm();
    });

    expect(onConfirm).toHaveBeenCalledTimes(1);
    await act(() => Promise.all([firstConfirmation, secondConfirmation]));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores further confirmations while the operation remains pending', async () => {
    const operation = deferredConfirmation();
    const onConfirm = jest.fn(() => operation.promise);
    const onClose = jest.fn();
    const { result } = renderHook(() =>
      useDocumentActionConfirm({ onConfirm, onClose, isOpen: true })
    );

    const confirmation = startConfirmation(result.current.handleConfirm);
    const duplicateConfirmation = startConfirmation(result.current.handleConfirm);

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => {
      operation.resolve();
      await Promise.all([confirmation, duplicateConfirmation]);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('preserves a rejection, keeps the dialog open, and allows a retry', async () => {
    const operation = deferredConfirmation();
    const error = new Error('Confirmation failed');
    const onConfirm = jest
      .fn()
      .mockImplementationOnce(() => operation.promise)
      .mockResolvedValue(undefined);
    const onClose = jest.fn();
    const { result } = renderHook(() =>
      useDocumentActionConfirm({ onConfirm, onClose, isOpen: true })
    );

    const confirmation = startConfirmation(result.current.handleConfirm);
    await act(async () => {
      operation.reject(error);
      await expect(confirmation).rejects.toBe(error);
    });
    expect(onClose).not.toHaveBeenCalled();

    await act(() => result.current.handleConfirm());
    expect(onConfirm).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps a successful confirmation locked until the dialog closes', async () => {
    const onConfirm = jest.fn().mockResolvedValue(undefined);
    const onClose = jest.fn();
    const { result } = renderHook(() =>
      useDocumentActionConfirm({ onConfirm, onClose, isOpen: true })
    );

    await act(() => result.current.handleConfirm());
    await act(() => result.current.handleConfirm());

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('allows another confirmation after closing and reopening the dialog', async () => {
    const onConfirm = jest.fn().mockResolvedValue(undefined);
    const onClose = jest.fn();
    const { result, rerender } = renderHook(
      ({ isOpen }) => useDocumentActionConfirm({ onConfirm, onClose, isOpen }),
      { initialProps: { isOpen: true } }
    );

    await act(() => result.current.handleConfirm());
    rerender({ isOpen: false });
    await act(() => result.current.handleConfirm());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    rerender({ isOpen: true });
    await act(() => result.current.handleConfirm());

    expect(onConfirm).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('does not unlock pending work when the dialog is closed and reopened', async () => {
    const operation = deferredConfirmation();
    const onConfirm = jest.fn(() => operation.promise);
    const onClose = jest.fn();
    const { result, rerender } = renderHook(
      ({ isOpen }) => useDocumentActionConfirm({ onConfirm, onClose, isOpen }),
      { initialProps: { isOpen: true } }
    );

    const confirmation = startConfirmation(result.current.handleConfirm);
    rerender({ isOpen: false });
    rerender({ isOpen: true });
    const duplicateConfirmation = startConfirmation(result.current.handleConfirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);

    await act(async () => {
      operation.resolve();
      await Promise.all([confirmation, duplicateConfirmation]);
    });
    rerender({ isOpen: false });
    rerender({ isOpen: true });
    await act(() => result.current.handleConfirm());
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  describe('isPending', () => {
    it('is true while the operation runs and false once it succeeds', async () => {
      const operation = deferredConfirmation();
      const onConfirm = jest.fn(() => operation.promise);
      const { result } = renderHook(() =>
        useDocumentActionConfirm({ onConfirm, onClose: jest.fn(), isOpen: true })
      );
      expect(result.current.isPending).toBe(false);

      const confirmation = startConfirmation(result.current.handleConfirm);
      expect(result.current.isPending).toBe(true);

      await act(async () => {
        operation.resolve();
        await confirmation;
      });
      expect(result.current.isPending).toBe(false);
    });

    it('is false again once the operation fails', async () => {
      const operation = deferredConfirmation();
      const error = new Error('Confirmation failed');
      const onConfirm = jest.fn(() => operation.promise);
      const { result } = renderHook(() =>
        useDocumentActionConfirm({ onConfirm, onClose: jest.fn(), isOpen: true })
      );

      const confirmation = startConfirmation(result.current.handleConfirm);
      expect(result.current.isPending).toBe(true);

      await act(async () => {
        operation.reject(error);
        await expect(confirmation).rejects.toBe(error);
      });
      expect(result.current.isPending).toBe(false);
    });

    it('stays true when the dialog is closed and reopened during the operation', async () => {
      const operation = deferredConfirmation();
      const onConfirm = jest.fn(() => operation.promise);
      const { result, rerender } = renderHook(
        ({ isOpen }) => useDocumentActionConfirm({ onConfirm, onClose: jest.fn(), isOpen }),
        { initialProps: { isOpen: true } }
      );

      const confirmation = startConfirmation(result.current.handleConfirm);
      rerender({ isOpen: false });
      rerender({ isOpen: true });
      expect(result.current.isPending).toBe(true);

      await act(async () => {
        operation.resolve();
        await confirmation;
      });
      expect(result.current.isPending).toBe(false);
    });
  });
});
