import { Flex, Typography } from '@strapi/design-system';
import { useIntl } from 'react-intl';

/** The body of a dialog that lowers another user's protection: what it does, and why we ask. */
const ReauthDescription = ({ body }: { body: string }) => {
  const { formatMessage } = useIntl();

  return (
    <Flex direction="column" alignItems="stretch" gap={2}>
      <Typography>{body}</Typography>
      <Typography textColor="neutral600">
        {formatMessage({
          id: 'Settings.permissions.users.mfa.reauth.description',
          defaultMessage: "This lowers another user's protection, so confirm it is you.",
        })}
      </Typography>
    </Flex>
  );
};

export { ReauthDescription };
