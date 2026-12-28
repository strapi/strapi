import * as React from 'react';

import { Box, Button, Flex, Grid, Typography } from '@strapi/design-system';
import { Check } from '@strapi/icons';
import pick from 'lodash/pick';
import { useIntl } from 'react-intl';
import { useMatch, useNavigate } from 'react-router-dom';
import * as yup from 'yup';

import { Update } from '../../../../../../shared/contracts/user';
import { MFA_ERROR_CODES } from '../../../../../../shared/utils/mfa-error-codes';
import { Form, FormHelpers } from '../../../../components/Form';
import { InputRenderer } from '../../../../components/FormInputs/Renderer';
import { Layouts } from '../../../../components/Layouts/Layout';
import { Page } from '../../../../components/PageHelpers';
import { PluginFormFields } from '../../../../components/PluginFormFields';
import { useTypedSelector } from '../../../../core/store/hooks';
import { BackButton } from '../../../../features/BackButton';
import { useNotification } from '../../../../features/Notifications';
import { useStrapiApp } from '../../../../features/StrapiApp';
import { useAPIErrorHandler } from '../../../../hooks/useAPIErrorHandler';
import { useEnterprise } from '../../../../hooks/useEnterprise';
import { useMfaErrorMessage } from '../../../../hooks/useMfaErrorMessage';
import { useRBAC } from '../../../../hooks/useRBAC';
import { selectAdminPermissions } from '../../../../selectors';
import { useGetMeQuery } from '../../../../services/auth';
import { useGetMfaStatusQuery } from '../../../../services/mfa';
import { useAdminUsers, useUpdateUserMutation } from '../../../../services/users';
import { isBaseQueryError } from '../../../../utils/baseQuery';
import { isMfaFeatureEnabled } from '../../../../utils/mfaFeature';
import { translatedErrors } from '../../../../utils/translatedErrors';
import { getDisplayName } from '../../../../utils/users';

import {
  CredentialChangeDialog,
  type CredentialChangeError,
} from './components/CredentialChangeDialog';
import { MagicLinkCE } from './components/MagicLinkCE';
import { RegenerateInvitationLink } from './components/RegenerateInvitationLink';
import { SelectRoles } from './components/SelectRoles';
import { TwoFactorPanel } from './components/TwoFactorPanel';
import { UserLockStatus } from './components/UserLockStatus';
import { COMMON_USER_SCHEMA } from './utils/validation';

import type { Data } from '@strapi/types';

const EDIT_VALIDATION_SCHEMA = yup.object().shape({
  ...COMMON_USER_SCHEMA,
  isActive: yup.bool(),
  roles: yup
    .array()
    .min(1, {
      id: translatedErrors.required.id,
      defaultMessage: 'This field is required',
    })
    .required({
      id: translatedErrors.required.id,
      defaultMessage: 'This field is required',
    }),
});

// A plugin that replaces the roles field may send none: the server checks the roles it saves
const REPLACED_ROLES_SCHEMA = EDIT_VALIDATION_SCHEMA.shape({ roles: yup.array() });

/** The refusals of a step-up token, which a new step-up in the dialog fixes. */
const STEP_UP_REFUSALS = new Set<unknown>([
  MFA_ERROR_CODES.REAUTH_REQUIRED,
  MFA_ERROR_CODES.REAUTH_INVALID,
  MFA_ERROR_CODES.REAUTH_METHOD_NOT_ALLOWED,
  MFA_ERROR_CODES.REAUTH_STALE_LOGIN,
]);

const fieldsToPick = ['email', 'firstname', 'lastname', 'username', 'isActive', 'roles'] as const;

/* -------------------------------------------------------------------------------------------------
 * EditPage
 * -----------------------------------------------------------------------------------------------*/

const EditPage = () => {
  const { formatMessage } = useIntl();
  const match = useMatch('/settings/users/:id');
  const id = match?.params?.id ?? '';
  const navigate = useNavigate();
  const { toggleNotification } = useNotification();
  const formFields = useStrapiApp('EditPage', (state) => state.formFields);
  const MagicLink = useEnterprise(
    MagicLinkCE,
    async () =>
      (
        await import('../../../../../../ee/admin/src/pages/SettingsPage/pages/Users/components/MagicLinkEE')
      ).MagicLinkEE
  );
  const {
    _unstableFormatAPIError: formatAPIError,
    _unstableFormatValidationErrors: formatValidationErrors,
  } = useAPIErrorHandler();
  const toMfaMessage = useMfaErrorMessage();

  const permissions = useTypedSelector(selectAdminPermissions);

  const {
    isLoading: isLoadingRBAC,
    allowedActions: { canUpdate },
  } = useRBAC({
    read: permissions.settings?.users.read ?? [],
    update: permissions.settings?.users.update ?? [],
  });

  const [updateUser, { isLoading: isUpdating }] = useUpdateUserMutation();
  const [justUnlocked, setJustUnlocked] = React.useState(false);

  // An admin with no local password signs in through an identity provider and has no password to
  // confirm a credential change with. Without two-factor authentication the server accepts the
  // change on the session's authority.
  const { data: me } = useGetMeQuery();
  const actorHasLocalPassword = me?.hasLocalPassword ?? true;
  // With two-factor authentication on, an actor who has a second factor, or no local password,
  // also steps up (`users.credentials`, naming the user). A 404 (the server's kill switch) leaves
  // `mfaStatus` undefined: no step-up.
  const mfaFeature = isMfaFeatureEnabled();
  const { data: mfaStatus, isLoading: isLoadingMfaStatus } = useGetMfaStatusQuery(undefined, {
    skip: !mfaFeature,
  });
  const mfaOn = mfaFeature && mfaStatus !== undefined;
  const credentialChangeNeedsStepUp = mfaOn && (mfaStatus.enabled || !mfaStatus.hasLocalPassword);

  const {
    data,
    error,
    isLoading: isLoadingAdminUsers,
  } = useAdminUsers(
    { id },
    {
      refetchOnMountOrArgChange: true,
    }
  );

  const [user] = data?.users ?? [];

  const [pendingCredentialChange, setPendingCredentialChange] = React.useState<{
    body: Omit<InitialData, 'confirmPassword'>;
    values: InitialData;
    actions: FormHelpers<InitialData>;
    changesRoles: boolean;
  } | null>(null);

  React.useEffect(() => {
    if (error) {
      // Redirect the user to the homepage if is not allowed to read
      if (error.name === 'UnauthorizedError') {
        toggleNotification({
          type: 'info',
          message: formatMessage({
            id: 'notification.permission.not-allowed-read',
            defaultMessage: 'You are not allowed to see this document',
          }),
        });

        navigate('/');
      } else {
        toggleNotification({
          type: 'danger',
          message: formatAPIError(error),
        });
      }
    }
  }, [error, formatAPIError, formatMessage, navigate, toggleNotification]);

  // The status decides whether a save or a new invitation link asks for a step-up first
  const isLoading = isLoadingAdminUsers || !MagicLink || isLoadingRBAC || isLoadingMfaStatus;

  if (isLoading) {
    return <Page.Loading />;
  }

  // Without the user, the form and its plugin fields would act as if they created one
  if (!user) {
    return <Page.Error />;
  }

  type InitialData = Pick<Update.Request['body'], (typeof fieldsToPick)[number] | 'plugins'> & {
    confirmPassword: string;
    password: string;
  };

  const initialData = {
    ...pick(user, fieldsToPick),
    roles: user.roles.map(({ id }) => id),
    password: '',
    confirmPassword: '',
  } satisfies InitialData;

  /** Resolves to a refusal for the confirmation dialog, or `undefined` when there is none. */
  const save = async (
    bodyRest: Omit<InitialData, 'confirmPassword'>,
    body: InitialData,
    actions: FormHelpers<InitialData>,
    { currentPassword, reauthToken }: { currentPassword?: string; reauthToken?: string } = {}
  ): Promise<CredentialChangeError | undefined> => {
    const res = await updateUser({
      id,
      ...bodyRest,
      ...(currentPassword !== undefined ? { currentPassword } : {}),
      ...(reauthToken ? { reauthToken } : {}),
    });

    if ('error' in res && isBaseQueryError(res.error)) {
      // A refused or expired step-up is retried in the dialog with a new one
      const errorCode = (res.error.details as { code?: unknown } | undefined)?.code;
      if (reauthToken && STEP_UP_REFUSALS.has(errorCode)) {
        return { field: 'stepUp', message: toMfaMessage(res.error) };
      }

      if (res.error.name === 'ValidationError') {
        const fieldErrors = formatValidationErrors(res.error);

        // A refused password is fixed in the dialog; anything else belongs to the form.
        if (currentPassword !== undefined && typeof fieldErrors.currentPassword === 'string') {
          return { field: 'currentPassword', message: fieldErrors.currentPassword };
        }

        actions.setErrors(fieldErrors);
      }

      setPendingCredentialChange(null);
      toggleNotification({
        type: 'danger',
        message: formatAPIError(res.error),
      });
    } else {
      setPendingCredentialChange(null);
      toggleNotification({
        type: 'success',
        message: formatMessage({ id: 'notification.success.saved', defaultMessage: 'Saved' }),
      });

      actions.setValues({
        ...pick(body, fieldsToPick),
        password: '',
        confirmPassword: '',
      });
    }

    return undefined;
  };

  const handleSubmit = async (body: InitialData, actions: FormHelpers<InitialData>) => {
    const { confirmPassword: _confirmPassword, ...bodyRest } = body;

    // Changing a user's email or password is confirmed with your own password first, and a
    // step-up when two-factor authentication asks for one. Resending the stored email is not a
    // change.
    const isChangingEmail =
      typeof bodyRest.email === 'string' &&
      bodyRest.email.toLowerCase() !== (user.email ?? '').toLowerCase();
    const isChangingPassword = Boolean(bodyRest.password);
    // With two-factor authentication on, the server confirms a role change like a credential
    // change. Resending the stored roles is not a change.
    const isChangingRoles = mfaOn && changesRoles(bodyRest.roles, user.roles);

    if (
      (actorHasLocalPassword || credentialChangeNeedsStepUp) &&
      (isChangingEmail || isChangingPassword || isChangingRoles)
    ) {
      setPendingCredentialChange({
        body: bodyRest,
        values: body,
        actions,
        changesRoles: isChangingRoles,
      });
      return;
    }

    await save(bodyRest, body, actions);
  };

  return (
    <Page.Main>
      <Page.Title>
        {formatMessage(
          { id: 'Settings.PageTitle', defaultMessage: 'Settings - {name}' },
          {
            name: 'Users',
          }
        )}
      </Page.Title>
      <Form
        method="PUT"
        onSubmit={handleSubmit}
        initialValues={initialData}
        validationSchema={
          formFields.replaces('user', 'roles') ? REPLACED_ROLES_SCHEMA : EDIT_VALIDATION_SCHEMA
        }
      >
        {({ isSubmitting, modified }) => {
          return (
            <>
              <Layouts.Header
                primaryAction={
                  <Button
                    disabled={isSubmitting || !canUpdate || !modified}
                    startIcon={<Check />}
                    loading={isSubmitting}
                    type="submit"
                    fullWidth
                  >
                    {formatMessage({ id: 'global.save', defaultMessage: 'Save' })}
                  </Button>
                }
                title={formatMessage(
                  {
                    id: 'app.containers.Users.EditPage.header.label',
                    defaultMessage: 'Edit {name}',
                  },
                  {
                    // @ts-expect-error – issues with the Entity ID type, still.
                    name: getDisplayName(initialData),
                  }
                )}
                navigationAction={
                  // The back link for mobile works differently; it is placed higher up in the DOM.
                  <Box display={{ initial: 'none', medium: 'block' }}>
                    <BackButton fallback="../users" />
                  </Box>
                }
              />
              <Layouts.Content>
                {user?.isRegistrationPending && (
                  <Box paddingBottom={6}>
                    <RegenerateInvitationLink
                      userId={user.id}
                      MagicLink={MagicLink}
                      canRegenerate={canUpdate}
                      needsStepUp={credentialChangeNeedsStepUp}
                    />
                  </Box>
                )}
                <Flex direction="column" alignItems="stretch" gap={7}>
                  <Box
                    background="neutral0"
                    hasRadius
                    shadow="filterShadow"
                    paddingTop={6}
                    paddingBottom={6}
                    paddingLeft={7}
                    paddingRight={7}
                  >
                    <Flex direction="column" alignItems="stretch" gap={4}>
                      <Typography variant="delta" tag="h2">
                        {formatMessage({
                          id: 'app.components.Users.ModalCreateBody.block-title.details',
                          defaultMessage: 'Details',
                        })}
                      </Typography>
                      <Grid.Root gap={5}>
                        {LAYOUT.map((row) =>
                          row.map(({ size, label, ...field }) => {
                            return (
                              <Grid.Item
                                key={field.name}
                                m={size}
                                xs={12}
                                direction="column"
                                alignItems="stretch"
                              >
                                <InputRenderer
                                  {...field}
                                  disabled={!canUpdate}
                                  label={formatMessage(label)}
                                  placeholder={
                                    'placeholder' in field
                                      ? formatMessage(field.placeholder)
                                      : undefined
                                  }
                                />
                              </Grid.Item>
                            );
                          })
                        )}
                      </Grid.Root>
                      {isMfaFeatureEnabled() && user.mfaLockedAt ? (
                        <UserLockStatus
                          userId={user.id}
                          lockedAt={user.mfaLockedAt}
                          canUpdate={canUpdate}
                          onUnlocked={() => setJustUnlocked(true)}
                        />
                      ) : null}
                    </Flex>
                  </Box>
                  <Box
                    background="neutral0"
                    hasRadius
                    shadow="filterShadow"
                    paddingTop={6}
                    paddingBottom={6}
                    paddingLeft={7}
                    paddingRight={7}
                  >
                    <Flex direction="column" alignItems="stretch" gap={4}>
                      <Typography variant="delta" tag="h2">
                        {formatMessage({
                          id: 'global.roles',
                          defaultMessage: "User's role",
                        })}
                      </Typography>
                      <Grid.Root gap={5}>
                        {formFields.replaces('user', 'roles') ? null : (
                          <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
                            <SelectRoles disabled={!canUpdate} />
                          </Grid.Item>
                        )}
                        <PluginFormFields form="user" entityId={user?.id} disabled={!canUpdate} />
                      </Grid.Root>
                    </Flex>
                  </Box>
                  {isMfaFeatureEnabled() && user.mfaEnabledAt !== undefined ? (
                    <TwoFactorPanel user={user} canUpdate={canUpdate} justUnlocked={justUnlocked} />
                  ) : null}
                </Flex>
              </Layouts.Content>
            </>
          );
        }}
      </Form>
      {/* Outside the form: a submit in the dialog must not also submit the user form. */}
      <CredentialChangeDialog
        open={pendingCredentialChange !== null}
        onClose={() => setPendingCredentialChange(null)}
        userId={user.id}
        requiresPassword={actorHasLocalPassword}
        requiresStepUp={credentialChangeNeedsStepUp}
        changesRoles={pendingCredentialChange?.changesRoles ?? false}
        loading={isUpdating}
        onConfirm={async (credentials) => {
          if (!pendingCredentialChange) {
            return undefined;
          }
          return save(
            pendingCredentialChange.body,
            pendingCredentialChange.values,
            pendingCredentialChange.actions,
            credentials
          );
        }}
      />
    </Page.Main>
  );
};

/** Whether the form's role ids name another set than the user's stored roles. */
const changesRoles = (roles: unknown, stored: Array<{ id: Data.ID }>): boolean => {
  if (!Array.isArray(roles)) {
    return false;
  }
  const requested = new Set(roles.map(String));
  const current = new Set(stored.map(({ id }) => String(id)));
  return requested.size !== current.size || [...requested].some((id) => !current.has(id));
};

/* -------------------------------------------------------------------------------------------------
 * EditPage LAYOUT
 * -----------------------------------------------------------------------------------------------*/

const LAYOUT = [
  [
    {
      label: {
        id: 'Auth.form.firstname.label',
        defaultMessage: 'First name',
      },
      name: 'firstname',
      placeholder: {
        id: 'Auth.form.firstname.placeholder',
        defaultMessage: 'e.g. Kai',
      },
      type: 'string' as const,
      size: 6,
      required: true,
    },
    {
      label: {
        id: 'Auth.form.lastname.label',
        defaultMessage: 'Last name',
      },
      name: 'lastname',
      placeholder: {
        id: 'Auth.form.lastname.placeholder',
        defaultMessage: 'e.g. Doe',
      },
      type: 'string' as const,
      size: 6,
    },
  ],
  [
    {
      label: {
        id: 'Auth.form.email.label',
        defaultMessage: 'Email',
      },
      name: 'email',
      placeholder: {
        id: 'Auth.form.email.placeholder',
        defaultMessage: 'e.g. kai.doe@strapi.io',
      },
      type: 'email' as const,
      size: 6,
      required: true,
    },
    {
      label: {
        id: 'Auth.form.username.label',
        defaultMessage: 'Username',
      },
      name: 'username',
      placeholder: {
        id: 'Auth.form.username.placeholder',
        defaultMessage: 'e.g. Kai_Doe',
      },
      type: 'string' as const,
      size: 6,
    },
  ],
  [
    {
      autoComplete: 'new-password',
      label: {
        id: 'global.password',
        defaultMessage: 'Password',
      },
      name: 'password',
      type: 'password' as const,
      size: 6,
    },
    {
      autoComplete: 'new-password',
      label: {
        id: 'Auth.form.confirmPassword.label',
        defaultMessage: 'Password confirmation',
      },
      name: 'confirmPassword',
      type: 'password' as const,
      size: 6,
    },
  ],
  [
    {
      label: {
        id: 'Auth.form.active.label',
        defaultMessage: 'Active',
      },
      name: 'isActive',
      type: 'boolean' as const,
      size: 6,
    },
  ],
];

const ProtectedEditPage = () => {
  const permissions = useTypedSelector((state) => state.admin_app.permissions.settings?.users.read);

  return (
    <Page.Protect permissions={permissions}>
      <EditPage />
    </Page.Protect>
  );
};

export { EditPage, ProtectedEditPage };
