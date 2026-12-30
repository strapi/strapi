import * as React from 'react';

import { Button, Dialog, Typography } from '@strapi/design-system';
import { WarningCircle } from '@strapi/icons';
import { useIntl } from 'react-intl';

import type { Confirmation } from './useSecurityActions';

interface ConfirmQuestionProps {
  confirmation: Confirmation;
  /** Closes the question: after the change ran, whether or not it was made */
  onClose: () => void;
}

/**
 * The question a change asks before it runs. The dialog stays open while the change is on its
 * way, its button showing it, and closes when the server has answered.
 */
const ConfirmQuestion = ({ confirmation, onClose }: ConfirmQuestionProps) => {
  const { formatMessage } = useIntl();
  const [busy, setBusy] = React.useState(false);
  const { title, message, action, danger, run } = confirmation;

  const handleConfirm = async () => {
    setBusy(true);

    try {
      await run();
    } finally {
      setBusy(false);
      onClose();
    }
  };

  return (
    <Dialog.Content>
      <Dialog.Header>{title}</Dialog.Header>
      <Dialog.Body
        icon={
          danger ? <WarningCircle width="2.4rem" height="2.4rem" fill="danger600" /> : undefined
        }
      >
        <Typography>{message}</Typography>
      </Dialog.Body>
      <Dialog.Footer>
        <Dialog.Cancel>
          <Button fullWidth variant="tertiary">
            {formatMessage({ id: 'app.components.Button.cancel', defaultMessage: 'Cancel' })}
          </Button>
        </Dialog.Cancel>
        <Button
          fullWidth
          variant={danger ? 'danger' : 'default'}
          loading={busy}
          onClick={handleConfirm}
        >
          {action}
        </Button>
      </Dialog.Footer>
    </Dialog.Content>
  );
};

export { ConfirmQuestion };
export type { ConfirmQuestionProps };
