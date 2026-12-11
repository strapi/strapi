import * as React from 'react';

import { useRBAC } from '@strapi/admin/strapi-admin';
import {
  Badge,
  Box,
  Button,
  Dialog,
  Flex,
  IconButton,
  Loader,
  Menu,
  Tooltip,
  Typography,
} from '@strapi/design-system';
import { More } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { useNavigate } from 'react-router-dom';

import { PERMISSIONS } from '../../constants';
import {
  useBanUserMutation,
  useGetUserProfileQuery,
  useGetUserSecurityQuery,
  useResetUserTwoFactorMutation,
  useRevokeUserSessionMutation,
  useRevokeUserSessionsMutation,
  useSendUserPasswordResetMutation,
  useSendUserVerificationMutation,
  useUnbanUserMutation,
  useUnlinkUserAccountMutation,
  useUnlockUserMutation,
} from '../../services/userSecurity';
import { formatDateTime } from '../../utils/formatDateTime';
import { getTranslation } from '../../utils/getTranslation';
import { EffectivePermissionsModal } from '../EffectivePermissions/EffectivePermissionsModal';

import { BanModal } from './BanModal';
import { ConfirmQuestion } from './ConfirmQuestion';
import { SessionsModal } from './SessionsModal';
import { isForbidden, useSecurityActions } from './useSecurityActions';

import type { UserSecurity } from '../../../../shared/contracts/user-security';

const USER_UID = 'plugin::end-users.user';
const PROFILE_UID = 'plugin::end-users.profile';

const CAN_UPDATE = [{ action: 'plugin::content-manager.explorer.update', subject: USER_UID }];

/** What the Content Manager gives a side panel: only what this one reads */
interface SecurityPanelProps {
  model: string;
  documentId?: string;
  document?: { documentId?: string; emailVerified?: boolean; email?: string };
}

interface RowProps {
  label: string;
  children: React.ReactNode;
}

/** One line of the panel: what it is on the left, what it holds and its action on the right */
const Row = ({ label, children }: RowProps) => (
  <Flex
    alignItems="baseline"
    gap={3}
    paddingTop={2}
    paddingBottom={2}
    borderColor="neutral150"
    style={{ borderTopWidth: 1, borderTopStyle: 'solid' }}
  >
    <Box width="7.2rem" shrink={0}>
      <Typography tag="span" variant="pi" textColor="neutral600">
        {label}
      </Typography>
    </Box>
    <Flex direction="column" alignItems="stretch" gap={1} flex="1" minWidth={0}>
      {children}
    </Flex>
  </Flex>
);

/** A value and the one action that changes it, on the same line */
const ValueLine = ({
  children,
  action,
}: {
  children: React.ReactNode;
  action?: React.ReactNode;
}) => (
  <Flex justifyContent="space-between" alignItems="center" gap={2}>
    {children}
    {action}
  </Flex>
);

/** An action of a row: text only, as the design's rows have them */
const RowAction = ({
  danger,
  ...props
}: React.ComponentProps<typeof Button> & { danger?: boolean }) => (
  <Button variant="ghost" size="S" {...props}>
    {danger ? (
      <Typography textColor="danger600" fontWeight="semiBold" variant="omega">
        {props.children}
      </Typography>
    ) : (
      props.children
    )}
  </Button>
);

/** The ban's reason in three lines, and the rest behind Show more */
const BanReason = ({ reason }: { reason: string }) => {
  const { formatMessage } = useIntl();
  const [expanded, setExpanded] = React.useState(false);
  const [overflowing, setOverflowing] = React.useState(false);
  const text = React.useRef<HTMLSpanElement>(null);

  React.useLayoutEffect(() => {
    const element = text.current;

    if (!expanded && element) {
      setOverflowing(element.scrollHeight > element.clientHeight + 1);
    }
  }, [reason, expanded]);

  return (
    <Flex direction="column" alignItems="flex-start" gap={1}>
      <Typography
        ref={text}
        variant="pi"
        textColor="neutral600"
        style={
          expanded
            ? undefined
            : {
                display: '-webkit-box',
                WebkitLineClamp: 3,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
              }
        }
      >
        {formatMessage(
          {
            id: getTranslation('security-panel.status.reason'),
            defaultMessage: 'Reason: {reason}',
          },
          { reason }
        )}
      </Typography>
      {(overflowing || expanded) && (
        <RowAction onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
          {expanded
            ? formatMessage({
                id: getTranslation('security-panel.status.show-less'),
                defaultMessage: 'Show less',
              })
            : formatMessage({
                id: getTranslation('security-panel.status.show-more'),
                defaultMessage: 'Show more',
              })}
        </RowAction>
      )}
    </Flex>
  );
};

const SecurityContent = ({
  documentId,
  emailVerified,
  email,
}: {
  documentId: string;
  /** The saved email is verified: there is nothing to resend */
  emailVerified: boolean;
  email?: string;
}) => {
  const { formatMessage, locale } = useIntl();
  const navigate = useNavigate();
  // The Content Manager's update on end users is not enough: the panel's changes need the plugin's
  // own action too
  const {
    allowedActions: { canUpdate },
  } = useRBAC(CAN_UPDATE);
  const {
    allowedActions: { canManage },
  } = useRBAC(PERMISSIONS.security);

  const { data, isLoading, error } = useGetUserSecurityQuery(documentId);
  const { data: profileId } = useGetUserProfileQuery(documentId);

  const [revokeSession] = useRevokeUserSessionMutation();
  const [revokeSessions] = useRevokeUserSessionsMutation();
  const [unlinkAccount] = useUnlinkUserAccountMutation();
  const [ban] = useBanUserMutation();
  const [unban] = useUnbanUserMutation();
  const [unlock] = useUnlockUserMutation();
  const [resetTwoFactor] = useResetUserTwoFactorMutation();
  const [sendPasswordReset] = useSendUserPasswordResetMutation();
  const [sendVerification] = useSendUserVerificationMutation();

  const { forbidden, confirmation, setConfirmation, sending, perform, sendEmail, confirm } =
    useSecurityActions();
  const [sessionsOpen, setSessionsOpen] = React.useState(false);
  const [banOpen, setBanOpen] = React.useState(false);
  const [permissionsOpen, setPermissionsOpen] = React.useState(false);

  const readForbidden = isForbidden(error);
  const canAct = canUpdate && canManage && !forbidden && !readForbidden;

  if (isLoading) {
    return (
      <Loader small>{formatMessage({ id: 'app.utils.loading', defaultMessage: 'Loading' })}</Loader>
    );
  }

  if (readForbidden) {
    return (
      <Typography textColor="neutral600">
        {formatMessage({
          id: getTranslation('security-panel.forbidden'),
          defaultMessage:
            'Your role can read only some fields of end users, so it cannot see their security.',
        })}
      </Typography>
    );
  }

  if (!data) {
    return (
      <Typography textColor="danger600">
        {formatMessage({
          id: getTranslation('security-panel.error'),
          defaultMessage: "This user's security could not be read.",
        })}
      </Typography>
    );
  }

  const security: UserSecurity = data;
  const { accounts, sessions, status } = security;
  const locked = status.lockedUntil !== null && new Date(status.lockedUntil).getTime() > Date.now();
  // A ban with no end date holds, and so does one whose end date is still ahead. The server refuses
  // the reset for the same user, since no reset mail goes to a banned address
  const banInForce =
    status.banned &&
    (status.banExpires === null || new Date(status.banExpires).getTime() > Date.now());
  const when = (value: string) => formatDateTime(value, { locale });

  const accountLabel = (providerId: string) =>
    providerId === 'credential'
      ? formatMessage({
          id: getTranslation('security-panel.methods.credential'),
          defaultMessage: 'Email and password',
        })
      : providerId;

  // Passkeys are one line of the list, however many there are, and never the last way in
  const methodCount = accounts.length + (security.passkeys > 0 ? 1 : 0);

  const unlink = (account: UserSecurity['accounts'][number]) => {
    const method = accountLabel(account.providerId);
    const password = account.providerId === 'credential';

    confirm(
      {
        title: password
          ? formatMessage({
              id: getTranslation('security-panel.methods.unlink-password-title'),
              defaultMessage: 'Unlink email and password?',
            })
          : formatMessage(
              {
                id: getTranslation('security-panel.methods.unlink-title'),
                defaultMessage: 'Unlink {method}?',
              },
              { method }
            ),
        message: password
          ? formatMessage({
              id: getTranslation('security-panel.methods.unlink-password-question'),
              defaultMessage: 'This user will no longer be able to sign in with a password.',
            })
          : formatMessage(
              {
                id: getTranslation('security-panel.methods.unlink-question'),
                defaultMessage: 'This user will no longer be able to sign in with {method}.',
              },
              { method }
            ),
        action: formatMessage({
          id: getTranslation('security-panel.methods.unlink'),
          defaultMessage: 'Unlink',
        }),
        danger: true,
      },
      () =>
        perform(
          unlinkAccount({ documentId, accountId: account.id }),
          formatMessage({
            id: getTranslation('security-panel.methods.unlinked'),
            defaultMessage: 'Sign-in method unlinked.',
          })
        )
    );
  };

  const askPasswordReset = () =>
    confirm(
      {
        title: formatMessage({
          id: getTranslation('security-panel.emails.reset-title'),
          defaultMessage: 'Send a password reset email?',
        }),
        message: email
          ? formatMessage(
              {
                id: getTranslation('security-panel.emails.reset-question'),
                defaultMessage: 'A password reset link will be sent to {email}.',
              },
              { email }
            )
          : formatMessage({
              id: getTranslation('security-panel.emails.reset-question-no-email'),
              defaultMessage: "A password reset link will be sent to this user's email address.",
            }),
        action: formatMessage({
          id: getTranslation('security-panel.emails.send'),
          defaultMessage: 'Send email',
        }),
      },
      () =>
        sendEmail(
          'reset',
          () => sendPasswordReset(documentId),
          formatMessage({
            id: getTranslation('security-panel.emails.reset-sent'),
            defaultMessage: 'Password reset email sent.',
          }),
          formatMessage({
            id: getTranslation('security-panel.emails.reset-failed'),
            defaultMessage:
              'The password reset email could not be sent. Check the email provider settings and try again.',
          })
        )
    );

  const askUnban = () =>
    confirm(
      {
        title: formatMessage({
          id: getTranslation('security-panel.status.unban-title'),
          defaultMessage: 'Unban this user?',
        }),
        message: formatMessage({
          id: getTranslation('security-panel.status.unban-question'),
          defaultMessage: 'The user will be able to sign in again straight away.',
        }),
        action: formatMessage({
          id: getTranslation('security-panel.status.unban-confirm'),
          defaultMessage: 'Unban user',
        }),
      },
      () =>
        perform(
          unban(documentId),
          formatMessage({
            id: getTranslation('security-panel.status.unbanned'),
            defaultMessage: 'User unbanned.',
          })
        )
    );

  const askResetTwoFactor = () =>
    confirm(
      {
        title: formatMessage({
          id: getTranslation('security-panel.two-factor.reset-title'),
          defaultMessage: 'Reset two-factor?',
        }),
        message: formatMessage({
          id: getTranslation('security-panel.two-factor.reset-question'),
          defaultMessage:
            'This user will be able to sign in without a second step until they set up two-factor again.',
        }),
        action: formatMessage({
          id: getTranslation('security-panel.two-factor.reset'),
          defaultMessage: 'Reset',
        }),
        danger: true,
      },
      () =>
        perform(
          resetTwoFactor(documentId),
          formatMessage({
            id: getTranslation('security-panel.two-factor.reset-done'),
            defaultMessage: 'Two-factor reset.',
          })
        )
    );

  const askSignOut = (sessionId: string) =>
    confirm(
      {
        title: formatMessage({
          id: getTranslation('security-panel.sessions.sign-out-title'),
          defaultMessage: 'Sign out this session?',
        }),
        message: formatMessage({
          id: getTranslation('security-panel.sessions.sign-out-question'),
          defaultMessage: 'The user will be signed out on this device.',
        }),
        action: formatMessage({
          id: getTranslation('security-panel.sessions.sign-out'),
          defaultMessage: 'Sign out',
        }),
        danger: true,
      },
      () =>
        perform(
          revokeSession({ documentId, sessionId }),
          formatMessage({
            id: getTranslation('security-panel.sessions.signed-out'),
            defaultMessage: 'Session signed out.',
          })
        )
    );

  const askSignOutAll = () =>
    confirm(
      {
        title: formatMessage({
          id: getTranslation('security-panel.sessions.sign-out-all-title'),
          defaultMessage: 'Sign out all sessions?',
        }),
        message: formatMessage(
          {
            id: getTranslation('security-panel.sessions.sign-out-all-question'),
            defaultMessage:
              '{count, plural, one {The user will be signed out on their only device.} other {The user will be signed out on all # devices.}}',
          },
          { count: sessions.length }
        ),
        action: formatMessage({
          id: getTranslation('security-panel.sessions.sign-out-all'),
          defaultMessage: 'Sign out all',
        }),
        danger: true,
      },
      async () => {
        // Nothing is left to show: the Sessions dialog closes with the confirmation
        if (
          await perform(
            revokeSessions(documentId),
            formatMessage({
              id: getTranslation('security-panel.sessions.signed-out-all'),
              defaultMessage: 'Signed out everywhere.',
            })
          )
        ) {
          setSessionsOpen(false);
        }
      }
    );

  const profileItem = (
    <Menu.Item
      disabled={!profileId}
      onSelect={() => navigate(`/content-manager/collection-types/${PROFILE_UID}/${profileId}`)}
    >
      {formatMessage({
        id: getTranslation('security-panel.profile.open'),
        defaultMessage: 'Open profile',
      })}
    </Menu.Item>
  );

  const resetLabel = formatMessage({
    id: getTranslation('security-panel.menu.reset'),
    defaultMessage: 'Send password reset email',
  });

  return (
    <Flex direction="column" alignItems="stretch" gap={2}>
      <Flex justifyContent="space-between" alignItems="center" gap={2}>
        <Typography variant="pi" textColor="neutral600">
          {!canAct &&
            (forbidden
              ? formatMessage({
                  id: getTranslation('security-panel.read-only-fields'),
                  defaultMessage:
                    'Your role is limited to some fields of end users, so these cannot be changed from here.',
                })
              : canUpdate && !canManage
                ? formatMessage({
                    id: getTranslation('security-panel.read-only-manage'),
                    defaultMessage:
                      'Changing these needs the permission to manage the Security panel of end users.',
                  })
                : formatMessage({
                    id: getTranslation('security-panel.read-only'),
                    defaultMessage: 'You can look at these, but not change them.',
                  }))}
        </Typography>
        <Menu.Root>
          <Menu.Trigger
            tag={IconButton}
            variant="ghost"
            label={formatMessage({
              id: getTranslation('security-panel.menu'),
              defaultMessage: 'More actions for this user',
            })}
            icon={<More />}
          />
          <Menu.Content>
            {canAct &&
              (banInForce ? (
                <Tooltip
                  description={formatMessage({
                    id: getTranslation('security-panel.emails.reset-banned'),
                    defaultMessage: 'Unban this user to send a password reset email.',
                  })}
                >
                  <Box>
                    <Menu.Item disabled>{resetLabel}</Menu.Item>
                  </Box>
                </Tooltip>
              ) : (
                <Menu.Item onSelect={askPasswordReset} disabled={sending !== null}>
                  {resetLabel}
                </Menu.Item>
              ))}
            <Menu.Item onSelect={() => setPermissionsOpen(true)}>
              {formatMessage({
                id: getTranslation('security-panel.permissions.effective'),
                defaultMessage: 'See what this user can access',
              })}
            </Menu.Item>
            {profileItem}
            {canAct && locked && !banInForce && (
              <>
                <Menu.Separator />
                <Menu.Item variant="danger" onSelect={() => setBanOpen(true)}>
                  {formatMessage({
                    id: getTranslation('security-panel.menu.ban'),
                    defaultMessage: 'Ban user',
                  })}
                </Menu.Item>
              </>
            )}
          </Menu.Content>
        </Menu.Root>
      </Flex>

      <Box>
        <Row
          label={formatMessage({
            id: getTranslation('security-panel.status'),
            defaultMessage: 'Status',
          })}
        >
          <ValueLine
            action={
              canAct && (
                <>
                  {banInForce ? (
                    <RowAction onClick={askUnban}>
                      {formatMessage({
                        id: getTranslation('security-panel.status.unban'),
                        defaultMessage: 'Unban',
                      })}
                    </RowAction>
                  ) : locked ? (
                    <RowAction
                      onClick={() =>
                        perform(
                          unlock(documentId),
                          formatMessage({
                            id: getTranslation('security-panel.status.unlocked'),
                            defaultMessage: 'User unlocked.',
                          }),
                          formatMessage({
                            id: getTranslation('security-panel.status.unlock-failed'),
                            defaultMessage: 'The user could not be unlocked. Try again.',
                          })
                        )
                      }
                    >
                      {formatMessage({
                        id: getTranslation('security-panel.status.unlock'),
                        defaultMessage: 'Unlock',
                      })}
                    </RowAction>
                  ) : (
                    <RowAction danger onClick={() => setBanOpen(true)}>
                      {formatMessage({
                        id: getTranslation('security-panel.status.ban'),
                        defaultMessage: 'Ban',
                      })}
                    </RowAction>
                  )}
                </>
              )
            }
          >
            {banInForce ? (
              <Badge backgroundColor="danger100" textColor="danger700">
                {formatMessage({
                  id: getTranslation('security-panel.status.banned'),
                  defaultMessage: 'Banned',
                })}
              </Badge>
            ) : locked ? (
              <Badge backgroundColor="warning100" textColor="warning700">
                {formatMessage({
                  id: getTranslation('security-panel.status.locked'),
                  defaultMessage: 'Locked',
                })}
              </Badge>
            ) : (
              <Badge backgroundColor="success100" textColor="success700">
                {formatMessage({
                  id: getTranslation('security-panel.status.active'),
                  defaultMessage: 'Active',
                })}
              </Badge>
            )}
          </ValueLine>
          {banInForce && (
            <>
              <Typography variant="pi" textColor="neutral600">
                {status.banExpires
                  ? formatMessage(
                      {
                        id: getTranslation('security-panel.status.until'),
                        defaultMessage: 'Until {date}',
                      },
                      { date: when(status.banExpires) }
                    )
                  : formatMessage({
                      id: getTranslation('security-panel.status.no-end'),
                      defaultMessage: 'Indefinitely',
                    })}
              </Typography>
              {status.banReason && <BanReason reason={status.banReason} />}
            </>
          )}
          {!banInForce && locked && status.lockedUntil && (
            <>
              <Typography variant="pi" textColor="neutral600">
                {formatMessage(
                  {
                    id: getTranslation('security-panel.status.until'),
                    defaultMessage: 'Until {date}',
                  },
                  { date: when(status.lockedUntil) }
                )}
              </Typography>
              <Typography variant="pi" textColor="neutral600">
                {formatMessage({
                  id: getTranslation('security-panel.status.locked-reason'),
                  defaultMessage: 'Too many failed sign-in attempts.',
                })}
              </Typography>
            </>
          )}
        </Row>

        <Row
          label={formatMessage({
            id: getTranslation('security-panel.methods'),
            defaultMessage: 'Sign-in',
          })}
        >
          {methodCount === 0 ? (
            <Typography>
              {formatMessage({
                id: getTranslation('security-panel.methods.none'),
                defaultMessage: 'None',
              })}
            </Typography>
          ) : (
            <Flex direction="column" alignItems="stretch" gap={2}>
              <Typography textColor="neutral600">
                {formatMessage(
                  {
                    id: getTranslation('security-panel.methods.count'),
                    defaultMessage:
                      '{count, plural, one {# sign-in method} other {# sign-in methods}}',
                  },
                  { count: methodCount }
                )}
              </Typography>
              <Box
                tag="ul"
                aria-label={formatMessage({
                  id: getTranslation('security-panel.methods.list'),
                  defaultMessage: 'Sign-in methods',
                })}
                tabIndex={0}
                maxHeight="20.4rem"
                overflow="auto"
                borderColor="neutral150"
                borderStyle="solid"
                borderWidth="1px"
                hasRadius
                style={{ listStyle: 'none' }}
              >
                {accounts.map((account) => {
                  const method = accountLabel(account.providerId);

                  return (
                    <Flex
                      key={account.id}
                      tag="li"
                      justifyContent="space-between"
                      alignItems="center"
                      gap={2}
                      minHeight="3.6rem"
                      paddingLeft={3}
                      paddingRight={3}
                    >
                      <Typography ellipsis title={method} minWidth={0}>
                        {method}
                      </Typography>
                      {canAct && accounts.length > 1 && (
                        <RowAction
                          aria-label={formatMessage(
                            {
                              id: getTranslation('security-panel.methods.unlink-label'),
                              defaultMessage: 'Unlink {method}',
                            },
                            { method }
                          )}
                          onClick={() => unlink(account)}
                        >
                          {formatMessage({
                            id: getTranslation('security-panel.methods.unlink'),
                            defaultMessage: 'Unlink',
                          })}
                        </RowAction>
                      )}
                    </Flex>
                  );
                })}
                {security.passkeys > 0 && (
                  <Flex tag="li" alignItems="center" minHeight="3.6rem" paddingLeft={3}>
                    <Typography>
                      {formatMessage(
                        {
                          id: getTranslation('security-panel.methods.passkeys'),
                          defaultMessage: '{count, plural, one {# passkey} other {# passkeys}}',
                        },
                        { count: security.passkeys }
                      )}
                    </Typography>
                  </Flex>
                )}
              </Box>
            </Flex>
          )}
        </Row>

        <Row
          label={formatMessage({
            id: getTranslation('security-panel.two-factor'),
            defaultMessage: 'Two-factor',
          })}
        >
          <ValueLine
            action={
              canAct &&
              security.twoFactor && (
                <RowAction
                  aria-label={formatMessage({
                    id: getTranslation('security-panel.two-factor.reset-label'),
                    defaultMessage: 'Reset two-factor',
                  })}
                  onClick={askResetTwoFactor}
                >
                  {formatMessage({
                    id: getTranslation('security-panel.two-factor.reset'),
                    defaultMessage: 'Reset',
                  })}
                </RowAction>
              )
            }
          >
            <Typography>
              {security.twoFactor
                ? formatMessage({
                    id: getTranslation('security-panel.two-factor.on'),
                    defaultMessage: 'On',
                  })
                : formatMessage({
                    id: getTranslation('security-panel.two-factor.off'),
                    defaultMessage: 'Off',
                  })}
            </Typography>
          </ValueLine>
        </Row>

        <Row
          label={formatMessage({
            id: getTranslation('security-panel.email'),
            defaultMessage: 'Email',
          })}
        >
          <ValueLine
            action={
              canAct &&
              !emailVerified && (
                <RowAction
                  aria-label={formatMessage({
                    id: getTranslation('security-panel.emails.verification-label'),
                    defaultMessage: 'Resend verification email',
                  })}
                  loading={sending === 'verification'}
                  disabled={sending !== null}
                  onClick={() =>
                    sendEmail(
                      'verification',
                      () => sendVerification(documentId),
                      formatMessage({
                        id: getTranslation('security-panel.emails.verification-sent'),
                        defaultMessage: 'Verification email sent.',
                      }),
                      formatMessage({
                        id: getTranslation('security-panel.emails.verification-failed'),
                        defaultMessage:
                          'The verification email could not be sent. Check the email provider settings and try again.',
                      })
                    )
                  }
                >
                  {formatMessage({
                    id: getTranslation('security-panel.emails.verification'),
                    defaultMessage: 'Resend',
                  })}
                </RowAction>
              )
            }
          >
            <Typography textColor={emailVerified ? undefined : 'warning600'}>
              {emailVerified
                ? formatMessage({
                    id: getTranslation('security-panel.email.verified'),
                    defaultMessage: 'Verified',
                  })
                : formatMessage({
                    id: getTranslation('security-panel.email.not-verified'),
                    defaultMessage: 'Not verified',
                  })}
            </Typography>
          </ValueLine>
        </Row>

        <Row
          label={formatMessage({
            id: getTranslation('security-panel.sessions'),
            defaultMessage: 'Sessions',
          })}
        >
          <ValueLine
            action={
              sessions.length > 0 && (
                <RowAction onClick={() => setSessionsOpen(true)}>
                  {canAct
                    ? formatMessage({
                        id: getTranslation('security-panel.sessions.manage'),
                        defaultMessage: 'Manage',
                      })
                    : formatMessage({
                        id: getTranslation('security-panel.sessions.view'),
                        defaultMessage: 'View',
                      })}
                </RowAction>
              )
            }
          >
            <Typography>
              {formatMessage(
                {
                  id: getTranslation('security-panel.sessions.count'),
                  defaultMessage: '{count, plural, =0 {No sessions} other {# active}}',
                },
                { count: sessions.length }
              )}
            </Typography>
          </ValueLine>
        </Row>
      </Box>

      <SessionsModal
        open={sessionsOpen}
        onClose={() => setSessionsOpen(false)}
        sessions={sessions}
        canSignOut={canAct}
        onSignOut={(session) => askSignOut(session.id)}
        onSignOutAll={askSignOutAll}
      />
      <BanModal
        open={banOpen}
        onClose={() => setBanOpen(false)}
        onBan={(body) =>
          perform(
            ban({ documentId, ...body }),
            formatMessage({
              id: getTranslation('security-panel.status.banned-done'),
              defaultMessage: 'User banned.',
            })
          )
        }
      />
      <EffectivePermissionsModal
        documentId={documentId}
        open={permissionsOpen}
        onClose={() => setPermissionsOpen(false)}
      />

      <Dialog.Root
        open={confirmation !== null}
        onOpenChange={(open) => !open && setConfirmation(null)}
      >
        {confirmation && (
          <ConfirmQuestion confirmation={confirmation} onClose={() => setConfirmation(null)} />
        )}
      </Dialog.Root>
    </Flex>
  );
};

/**
 * The Security panel of an end user's edit view in the Content Manager. It shows only for the
 * end-user type, and once the user is saved: a new user has no security yet.
 */
const SecurityPanel = ({ model, documentId, document }: SecurityPanelProps) => {
  const { formatMessage } = useIntl();

  if (model !== USER_UID || !documentId || !document?.documentId) {
    return null;
  }

  return {
    title: formatMessage({
      id: getTranslation('security-panel.title'),
      defaultMessage: 'Security',
    }),
    content: (
      <SecurityContent
        documentId={documentId}
        emailVerified={document.emailVerified === true}
        email={document.email}
      />
    ),
  };
};

export { SecurityPanel };
export type { SecurityPanelProps };
