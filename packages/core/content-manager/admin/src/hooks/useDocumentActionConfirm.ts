import * as React from 'react';

interface UseDocumentActionConfirmOptions {
  onConfirm?: () => void | Promise<void>;
  onClose: () => void;
  isOpen: boolean | undefined;
}

const useDocumentActionConfirm = ({
  onConfirm,
  onClose,
  isOpen,
}: UseDocumentActionConfirmOptions) => {
  // The ref blocks a second click before React renders; the state shows the lock to the user.
  const status = React.useRef<'idle' | 'pending' | 'confirmed'>('idle');
  const [isPending, setIsPending] = React.useState(false);

  React.useEffect(() => {
    // Closing or reopening a dialog must not unlock an operation that is still pending.
    if (status.current !== 'pending') {
      status.current = 'idle';
    }
  }, [isOpen]);

  const handleConfirm = async () => {
    if (!isOpen || status.current !== 'idle') {
      return;
    }

    status.current = 'pending';
    setIsPending(true);

    try {
      if (onConfirm) {
        await onConfirm();
      }
      // Keep success locked until the dialog closes, including its closing render.
      status.current = 'confirmed';
      onClose();
    } catch (error) {
      status.current = 'idle';
      throw error;
    } finally {
      setIsPending(false);
    }
  };

  return { handleConfirm, isPending };
};

export { useDocumentActionConfirm };
