import * as React from 'react';

import { type ButtonProps } from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { FormConfirmDialog } from '../FormConfirmDialog';

import { StepUpFields } from './StepUpFields';
import { useStepUp, type StepUpOptions } from './useStepUp';

import type { StepUpAction } from '../../../../shared/contracts/mfa';

interface StepUpDialogProps extends Pick<StepUpOptions, 'subjectId'> {
  open: boolean;
  /** Called when the dialog is dismissed (Cancel, Escape). */
  onClose: () => void;
  action: StepUpAction;
  /**
   * Sends the request the step-up authorises, with the token in its header. Resolves `undefined`
   * once it went through (the caller then closes the dialog), or a message to show, in which case
   * the dialog stays open for another try with a fresh step-up.
   */
  onConfirm: (reauthToken: string) => Promise<string | undefined>;
  /** "Confirm it is you" by default. */
  title?: React.ReactNode;
  /** What the action does, shown above the step-up. */
  children?: React.ReactNode;
  /** "Confirm" by default. */
  confirmLabel?: React.ReactNode;
  /** `danger-light` by default, like `ConfirmDialog`. */
  variant?: ButtonProps['variant'];
  iconTone?: 'danger' | 'primary';
}

/**
 * A confirmation that proves it is the user before a sensitive action, in one dialog: what the
 * action does, then the step-up fields (`StepUpFields`), then the action itself with the fresh
 * token. A new token is obtained on every submit, so a refused request is retried with a new one.
 */
const StepUpDialog = ({
  open,
  onClose,
  action,
  subjectId,
  onConfirm,
  title,
  children,
  confirmLabel,
  variant,
  iconTone,
}: StepUpDialogProps) => {
  const { formatMessage } = useIntl();
  const stepUp = useStepUp(action, { subjectId });
  const [submitting, setSubmitting] = React.useState(false);
  const inFlightRef = React.useRef(false);

  const close = () => {
    stepUp.reset();
    onClose();
  };

  const handleSubmit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    // Rendered through a portal: React would bubble the submit into a form around the caller
    event?.stopPropagation();
    if (inFlightRef.current || !stepUp.canSubmit) {
      return;
    }
    inFlightRef.current = true;
    setSubmitting(true);

    try {
      const reauthToken = await stepUp.requestToken();
      if (!reauthToken) {
        return;
      }
      const message = await onConfirm(reauthToken);
      if (message) {
        stepUp.setError(message);
        return;
      }
      stepUp.reset();
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <FormConfirmDialog
      open={open}
      onClose={close}
      title={
        title ??
        formatMessage({ id: 'Settings.mfa.stepUp.title', defaultMessage: 'Confirm it is you' })
      }
      confirmLabel={
        confirmLabel ??
        formatMessage({ id: 'Settings.mfa.stepUp.confirm', defaultMessage: 'Confirm' })
      }
      variant={variant}
      iconTone={iconTone}
      canSubmit={stepUp.canSubmit}
      loading={submitting}
      onSubmit={handleSubmit}
      fields={<StepUpFields stepUp={stepUp} />}
    >
      {children}
    </FormConfirmDialog>
  );
};

export { StepUpDialog };
export type { StepUpDialogProps };
