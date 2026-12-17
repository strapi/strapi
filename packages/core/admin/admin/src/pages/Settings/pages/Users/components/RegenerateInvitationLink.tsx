import * as React from 'react';

import { Box, Button, Flex, Typography } from '@strapi/design-system';
import { ArrowClockwise } from '@strapi/icons';
import { useIntl } from 'react-intl';

import { StepUpDialog } from '../../../../../components/StepUp/StepUpDialog';
import { useNotification } from '../../../../../features/Notifications';
import { useAPIErrorHandler } from '../../../../../hooks/useAPIErrorHandler';
import { useRegenerateRegistrationTokenMutation } from '../../../../../services/users';

import type { MagicLinkCEProps } from './MagicLinkCE';
import type { Data } from '@strapi/types';

interface RegenerateInvitationLinkProps {
  userId: Data.ID;
  /** The CE or EE invitation link box, shown with the new link. */
  MagicLink: React.ComponentType<MagicLinkCEProps>;
  canRegenerate: boolean;
  /**
   * Two-factor authentication asks the acting admin for a step-up (`users.credentials`, naming
   * the user) before a credential change on another user, which a new invitation link is.
   */
  needsStepUp?: boolean;
}

/**
 * For a user who has not accepted their invitation. The link is only readable when it is issued,
 * so the panel cannot show the current one: it issues a new one instead, which replaces it.
 */
const RegenerateInvitationLink = ({
  userId,
  MagicLink,
  canRegenerate,
  needsStepUp = false,
}: RegenerateInvitationLinkProps) => {
  const { formatMessage } = useIntl();
  const { toggleNotification } = useNotification();
  const { _unstableFormatAPIError: formatAPIError } = useAPIErrorHandler();
  const [regenerate, { isLoading }] = useRegenerateRegistrationTokenMutation();
  const [registrationToken, setRegistrationToken] = React.useState<string | null>(null);
  const [isStepUpOpen, setIsStepUpOpen] = React.useState(false);

  /** Resolves a message when the request was refused, like `StepUpDialog`'s `onConfirm`. */
  const send = async (reauthToken?: string): Promise<string | undefined> => {
    const res = await regenerate({ id: userId, reauthToken });

    if ('error' in res) {
      return formatAPIError(res.error);
    }

    setRegistrationToken(res.data.registrationToken);
    return undefined;
  };

  const handleClick = async () => {
    if (needsStepUp) {
      setIsStepUpOpen(true);
      return;
    }

    const message = await send();
    if (message) {
      toggleNotification({ type: 'danger', message });
    }
  };

  const buttonLabel = formatMessage({
    id: 'app.components.Users.RegenerateInvitationLink.button',
    defaultMessage: 'Regenerate invitation link',
  });

  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
      <Box
        background="neutral0"
        hasRadius
        shadow="filterShadow"
        paddingTop={4}
        paddingBottom={4}
        paddingLeft={6}
        paddingRight={6}
      >
        <Flex justifyContent="space-between" alignItems="center" gap={4} wrap="wrap">
          <Typography variant="omega" textColor="neutral600">
            {formatMessage({
              id: 'app.components.Users.RegenerateInvitationLink.description',
              defaultMessage:
                'This user has not accepted their invitation yet. The invitation link is only shown when it is created: generate a new one to share it again. The previous link will stop working.',
            })}
          </Typography>
          <Button
            variant="secondary"
            startIcon={<ArrowClockwise />}
            onClick={handleClick}
            loading={isLoading && !isStepUpOpen}
            disabled={!canRegenerate}
          >
            {buttonLabel}
          </Button>
        </Flex>
      </Box>
      {registrationToken && <MagicLink registrationToken={registrationToken} />}
      {needsStepUp && (
        <StepUpDialog
          open={isStepUpOpen}
          onClose={() => setIsStepUpOpen(false)}
          action="users.credentials"
          subjectId={userId}
          variant="default"
          iconTone="primary"
          confirmLabel={buttonLabel}
          onConfirm={async (reauthToken) => {
            const message = await send(reauthToken);
            if (!message) {
              setIsStepUpOpen(false);
            }
            return message;
          }}
        >
          <Typography>
            {formatMessage({
              id: 'app.components.Users.RegenerateInvitationLink.stepUp',
              defaultMessage:
                'Anyone with the new link can register as this user. Confirm it is you to generate it.',
            })}
          </Typography>
        </StepUpDialog>
      )}
    </Flex>
  );
};

export { RegenerateInvitationLink };
export type { RegenerateInvitationLinkProps };
