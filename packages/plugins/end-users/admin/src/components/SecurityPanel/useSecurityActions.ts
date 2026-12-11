import * as React from 'react';

import { useAPIErrorHandler, useNotification } from '@strapi/admin/strapi-admin';

type Outcome = PromiseLike<{ data?: unknown; error?: unknown }>;

/** The question a change asks first: what it is called, what it does and how to say yes */
interface Question {
  title: string;
  message: string;
  /** What the confirming button says */
  action: string;
  /** A change that takes something away is a danger; one that gives it back is not */
  danger?: boolean;
}

interface Confirmation extends Question {
  run: () => Promise<unknown>;
}

const isForbidden = (error: unknown) =>
  typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 403;

/** The server refused with a message of its own: a server error carries none worth showing */
const hasServerMessage = (error: unknown) => {
  const { status, message } = (error ?? {}) as { status?: unknown; message?: unknown };

  return (
    typeof message === 'string' && message !== '' && !(typeof status === 'number' && status >= 500)
  );
};

/**
 * What the Security panel's buttons share: running a change and telling what came of it, falling
 * back to read-only when the server forbids it, one email at a time, and the question a change
 * asks first.
 */
const useSecurityActions = () => {
  const { toggleNotification } = useNotification();
  const { _unstableFormatAPIError: formatAPIError } = useAPIErrorHandler();

  const [forbidden, setForbidden] = React.useState(false);
  const [confirmation, setConfirmation] = React.useState<Confirmation | null>(null);
  // The email in flight, if any: its buttons stay disabled until the server has answered
  const [sending, setSending] = React.useState<'reset' | 'verification' | null>(null);
  const sendingRef = React.useRef(false);

  /**
   * Runs a change: tells what happened, and falls back to read-only when the server forbids it. A
   * refusal says why in the server's own words; a failure with no words of its own (a server error)
   * says `failure` instead.
   */
  const perform = async (result: Outcome, success: string, failure?: string): Promise<boolean> => {
    const outcome = await result;

    if ('error' in outcome && outcome.error) {
      if (isForbidden(outcome.error)) {
        setForbidden(true);
      } else {
        toggleNotification({
          type: 'danger',
          message:
            failure && !hasServerMessage(outcome.error)
              ? failure
              : formatAPIError(outcome.error as Parameters<typeof formatAPIError>[0]),
        });
      }

      return false;
    }

    toggleNotification({ type: 'success', message: success });

    return true;
  };

  /** One email at a time: a second click while one is on its way sends nothing */
  const sendEmail = async (
    kind: 'reset' | 'verification',
    send: () => Outcome,
    success: string,
    failure?: string
  ) => {
    if (sendingRef.current) {
      return;
    }

    sendingRef.current = true;
    setSending(kind);

    try {
      await perform(send(), success, failure);
    } finally {
      sendingRef.current = false;
      setSending(null);
    }
  };

  const confirm = (question: Question, run: () => Promise<unknown>) =>
    setConfirmation({ ...question, run });

  return { forbidden, confirmation, setConfirmation, sending, perform, sendEmail, confirm };
};

export { isForbidden, useSecurityActions };
export type { Confirmation, Question };
