import {
  Box,
  Button,
  Flex,
  Modal,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  Typography,
  VisuallyHidden,
} from '@strapi/design-system';
import { useIntl } from 'react-intl';

import { describeUserAgent } from '../../utils/describeUserAgent';
import { formatDateTime } from '../../utils/formatDateTime';
import { getTranslation } from '../../utils/getTranslation';

import type { UserSecuritySession } from '../../../../shared/contracts/user-security';

interface SessionsModalProps {
  open: boolean;
  onClose: () => void;
  sessions: UserSecuritySession[];
  /** Whether the admin may sign sessions out */
  canSignOut: boolean;
  /** Asks to sign one session out: the panel confirms it */
  onSignOut: (session: UserSecuritySession) => void;
  /** Asks to sign every session out: the panel confirms it */
  onSignOutAll: () => void;
}

const HEAD_STYLE = { position: 'sticky', top: 0, zIndex: 1 } as const;

/** The sessions a user is signed in on, newest first, each of which can be signed out */
const SessionsModal = ({
  open,
  onClose,
  sessions,
  canSignOut,
  onSignOut,
  onSignOutAll,
}: SessionsModalProps) => {
  const { formatMessage, locale } = useIntl();

  const when = (value: string) => formatDateTime(value, { locale });
  const newestFirst = [...sessions].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );

  const heading = (id: string, defaultMessage: string, paddingLeft?: string) => (
    <Th style={{ ...HEAD_STYLE, ...(paddingLeft && { paddingLeft }) }}>
      <Typography variant="sigma" tag="span" textColor="neutral600">
        {formatMessage({ id: getTranslation(id), defaultMessage })}
      </Typography>
    </Th>
  );

  return (
    <Modal.Root open={open} onOpenChange={(isOpen: boolean) => !isOpen && onClose()}>
      <Modal.Content>
        <Modal.Header>
          <Modal.Title>
            {formatMessage({
              id: getTranslation('security-panel.sessions.title'),
              defaultMessage: 'Sessions',
            })}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {sessions.length === 0 ? (
            <Typography textColor="neutral600">
              {formatMessage({
                id: getTranslation('security-panel.sessions.none'),
                defaultMessage: 'This user is not signed in anywhere.',
              })}
            </Typography>
          ) : (
            <Flex direction="column" alignItems="stretch" gap={3}>
              <Typography textColor="neutral600">
                {formatMessage(
                  {
                    id: getTranslation('security-panel.sessions.summary'),
                    defaultMessage:
                      'This user has {count, plural, one {# active session} other {# active sessions}}.',
                  },
                  { count: sessions.length }
                )}
              </Typography>
              {/* The list scrolls in its own box, so the header and the footer stay in view */}
              <Box
                tabIndex={0}
                aria-label={formatMessage({
                  id: getTranslation('security-panel.sessions.list'),
                  defaultMessage: 'Sessions list',
                })}
                maxHeight="42rem"
                overflow="auto"
                borderColor="neutral150"
                borderStyle="solid"
                borderWidth="1px"
                hasRadius
              >
                <Table colCount={4} rowCount={newestFirst.length + 1}>
                  <Thead>
                    <Tr>
                      {heading('security-panel.sessions.device', 'Device')}
                      {heading('security-panel.sessions.started', 'Signed in')}
                      {heading('security-panel.sessions.expires', 'Expires')}
                      <Th style={HEAD_STYLE}>
                        <VisuallyHidden>
                          {formatMessage({
                            id: getTranslation('security-panel.sessions.actions'),
                            defaultMessage: 'Actions',
                          })}
                        </VisuallyHidden>
                      </Th>
                    </Tr>
                  </Thead>
                  <Tbody>
                    {newestFirst.map((session) => {
                      const device = describeUserAgent(session.userAgent);

                      return (
                        <Tr key={session.id}>
                          <Td maxWidth="24rem">
                            <Flex direction="column" alignItems="flex-start" gap={1}>
                              {/* The whole string is the title: it is long, and must not widen the modal */}
                              <Typography
                                fontWeight="bold"
                                ellipsis
                                title={session.userAgent ?? undefined}
                                maxWidth="100%"
                              >
                                {device ?? '-'}
                              </Typography>
                              {session.ipAddress && (
                                <Typography variant="pi" textColor="neutral600">
                                  {session.ipAddress}
                                </Typography>
                              )}
                            </Flex>
                          </Td>
                          <Td>
                            <Typography textColor="neutral600" style={{ whiteSpace: 'nowrap' }}>
                              {when(session.createdAt)}
                            </Typography>
                          </Td>
                          <Td>
                            <Typography textColor="neutral600" style={{ whiteSpace: 'nowrap' }}>
                              {when(session.expiresAt)}
                            </Typography>
                          </Td>
                          <Td>
                            {canSignOut && (
                              <Flex justifyContent="flex-end">
                                <Button
                                  variant="tertiary"
                                  size="S"
                                  onClick={() => onSignOut(session)}
                                >
                                  {formatMessage({
                                    id: getTranslation('security-panel.sessions.sign-out'),
                                    defaultMessage: 'Sign out',
                                  })}
                                </Button>
                              </Flex>
                            )}
                          </Td>
                        </Tr>
                      );
                    })}
                  </Tbody>
                </Table>
              </Box>
            </Flex>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Modal.Close>
            <Button variant="tertiary">
              {formatMessage({ id: 'global.close', defaultMessage: 'Close' })}
            </Button>
          </Modal.Close>
          {canSignOut && sessions.length > 0 && (
            <Button variant="danger" onClick={onSignOutAll}>
              {formatMessage({
                id: getTranslation('security-panel.sessions.sign-out-all'),
                defaultMessage: 'Sign out all',
              })}
            </Button>
          )}
        </Modal.Footer>
      </Modal.Content>
    </Modal.Root>
  );
};

export { SessionsModal };
export type { SessionsModalProps };
