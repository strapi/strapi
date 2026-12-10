import * as React from 'react';

import { Box, Button, Flex, useNotifyAT, Grid, Typography } from '@strapi/design-system';
import { Check } from '@strapi/icons';
import upperFirst from 'lodash/upperFirst';
import { useIntl } from 'react-intl';
import * as yup from 'yup';

import { Form, FormHelpers } from '../components/Form';
import { InputRenderer } from '../components/FormInputs/Renderer';
import { useGuidedTour } from '../components/GuidedTour/Context';
import { Layouts } from '../components/Layouts/Layout';
import { Page } from '../components/PageHelpers';
import { Panel } from '../components/Panel';
import { useTypedDispatch, useTypedSelector } from '../core/store/hooks';
import { useAuth } from '../features/Auth';
import { useNotification } from '../features/Notifications';
import { useTracking } from '../features/Tracking';
import { useAPIErrorHandler } from '../hooks/useAPIErrorHandler';
import { useIsDesktop } from '../hooks/useMediaQuery';
import { useMfaErrorMessage } from '../hooks/useMfaErrorMessage';
import { AppState, setAppTheme } from '../reducer';
import { useGetMeQuery, useIsSSOLockedQuery, useUpdateMeMutation } from '../services/auth';
import { useGetMfaStatusQuery } from '../services/mfa';
import { isBaseQueryError } from '../utils/baseQuery';
import { isMfaFeatureEnabled } from '../utils/mfaFeature';
import { translatedErrors } from '../utils/translatedErrors';
import { getDisplayName } from '../utils/users';

import { EmailChangeDialog, type ConfirmError } from './Profile/EmailChangeDialog';
import { TwoFactorSection } from './Profile/TwoFactorSection';
import { COMMON_USER_SCHEMA } from './Settings/pages/Users/utils/validation';

import type { UpdateMe } from '../../../shared/contracts/users';

const PROFILE_VALIDTION_SCHEMA = yup.object().shape({
  ...COMMON_USER_SCHEMA,
  currentPassword: yup
    .string()
    // @ts-expect-error – no idea why this is failing.
    .when(['password', 'confirmPassword'], (password, confirmPassword, passSchema) => {
      return password || confirmPassword
        ? passSchema
            .required({
              id: translatedErrors.required.id,
              defaultMessage: 'This field is required',
            })
            .nullable()
        : passSchema;
    }),
  preferedLanguage: yup.string().nullable(),
});

/* -------------------------------------------------------------------------------------------------
 * ProfilePage
 * -----------------------------------------------------------------------------------------------*/

const ProfilePage = () => {
  const isDesktop = useIsDesktop();
  const localeNames = useTypedSelector((state) => state.admin_app.language.localeNames);
  const { formatMessage } = useIntl();
  const { trackUsage } = useTracking();
  const { toggleNotification } = useNotification();
  const { notifyStatus } = useNotifyAT();
  const currentTheme = useTypedSelector((state) => state.admin_app.theme.currentTheme);
  const dispatch = useTypedDispatch();
  const {
    _unstableFormatValidationErrors: formatValidationErrors,
    _unstableFormatAPIError: formatApiError,
  } = useAPIErrorHandler();

  const user = useAuth('ProfilePage', (state) => state.user);
  const toMfaMessage = useMfaErrorMessage();

  React.useEffect(() => {
    if (user) {
      notifyStatus(
        formatMessage({
          id: 'Settings.profile.form.notify.data.loaded',
          defaultMessage: 'Your profile data has been loaded',
        })
      );
    } else {
      toggleNotification({
        type: 'danger',
        message: formatMessage({ id: 'notification.error', defaultMessage: 'An error occurred' }),
      });
    }
  }, [formatMessage, notifyStatus, toggleNotification, user]);

  const [updateMe, { isLoading: isSubmittingForm }] = useUpdateMeMutation();

  const {
    isLoading,
    data: dataSSO,
    error,
  } = useIsSSOLockedQuery(undefined, {
    skip: !(window.strapi.isEE && window.strapi.features.isEnabled('sso')),
  });

  React.useEffect(() => {
    if (error) {
      toggleNotification({
        type: 'danger',
        message: formatMessage({ id: 'Settings.permissions.users.sso.provider.error' }),
      });
    }
  }, [error, formatMessage, toggleNotification]);

  type UpdateUsersMeBody = UpdateMe.Request['body'] & {
    confirmPassword: string;
    currentTheme: AppState['theme']['currentTheme'];
  };

  // `hasLocalPassword` comes from `/users/me`; it is false for an account that signs in through its
  // identity provider, whose email is managed there.
  const { data: me } = useGetMeQuery();
  const hasLocalPassword = me?.hasLocalPassword ?? true;
  const mfaFeature = isMfaFeatureEnabled();
  // Only asked once the SSO lock is known: a locked account has no two-factor section to ask for.
  const { data: mfaStatus } = useGetMfaStatusQuery(undefined, {
    skip: !mfaFeature || isLoading || (dataSSO?.isSSOLocked ?? false),
  });
  // With two-factor authentication set up, an email or password change also takes a step-up. Off,
  // it takes the current password alone.
  const credentialChangeNeedsStepUp = mfaFeature && Boolean(mfaStatus?.enabled);

  const [pendingEmailChange, setPendingEmailChange] = React.useState<{
    change: 'email' | 'password';
    data: UpdateMe.Request['body'];
    currentTheme: AppState['theme']['currentTheme'];
    setErrors: FormHelpers<UpdateUsersMeBody>['setErrors'];
  } | null>(null);

  /** Resolves to a refusal for the email confirmation dialog, or `undefined` when there is none. */
  const save = async (
    dataToSend: UpdateMe.Request['body'],
    currentTheme: AppState['theme']['currentTheme'],
    setErrors: FormHelpers<UpdateUsersMeBody>['setErrors'],
    {
      fromEmailDialog = false,
      reauthToken,
    }: { fromEmailDialog?: boolean; reauthToken?: string } = {}
  ): Promise<ConfirmError | undefined> => {
    const res = await updateMe(reauthToken ? { ...dataToSend, reauthToken } : dataToSend);

    if ('data' in res) {
      setPendingEmailChange(null);
      dispatch(setAppTheme(currentTheme));

      trackUsage('didChangeMode', { newMode: currentTheme });

      toggleNotification({
        type: 'success',
        message: formatMessage({ id: 'notification.success.saved', defaultMessage: 'Saved' }),
      });
      return undefined;
    }

    if ('error' in res) {
      if (fromEmailDialog && isBaseQueryError(res.error)) {
        // Credential problems are fixed in the dialog; anything else (a taken email, for one)
        // belongs to the form, so the dialog closes and the form shows it.
        const fieldErrors =
          res.error.name === 'ValidationError' ? formatValidationErrors(res.error) : {};
        if (typeof fieldErrors.currentPassword === 'string') {
          return { field: 'currentPassword', message: fieldErrors.currentPassword };
        }
        // A refused or expired step-up: the dialog asks for a new one
        const details = res.error.details as { code?: string } | undefined;
        if (details?.code) {
          return { field: 'stepUp', message: toMfaMessage(res.error) };
        }
        setPendingEmailChange(null);
      }

      if (isBaseQueryError(res.error) && res.error.name === 'ValidationError') {
        setErrors(formatValidationErrors(res.error));
      } else if (isBaseQueryError(res.error)) {
        toggleNotification({
          type: 'danger',
          message: formatApiError(res.error),
        });
      } else {
        toggleNotification({
          type: 'danger',
          message: formatMessage({ id: 'notification.error', defaultMessage: 'An error occurred' }),
        });
      }
    }
    return undefined;
  };

  const handleSubmit = async (
    body: UpdateUsersMeBody,
    { setErrors }: FormHelpers<UpdateUsersMeBody>
  ) => {
    const { confirmPassword: _confirmPassword, currentTheme, ...bodyRest } = body;
    let dataToSend = bodyRest;

    // The password fields are optional. If the user didn't touch them, don't send any password
    // to the API, because an empty string would throw a validation error
    if (dataToSend.password === '') {
      const {
        password: _password,
        currentPassword: _currentPassword,
        ...passwordRequestBodyRest
      } = dataToSend;
      dataToSend = passwordRequestBodyRest;
    }
    if (dataToSend.currentPassword === '') {
      const { currentPassword: _empty, ...withoutCurrentPassword } = dataToSend;
      dataToSend = withoutCurrentPassword;
    }

    // A new email is confirmed with the current password (and a step-up with two-factor
    // authentication) first. Resending the stored address is not a change. A new password already
    // carries the current one from the form, so it only needs the dialog for the step-up.
    const isChangingEmail =
      hasLocalPassword &&
      typeof dataToSend.email === 'string' &&
      dataToSend.email.toLowerCase() !== (user?.email ?? '').toLowerCase();
    const isChangingPassword = typeof dataToSend.password === 'string';

    if (isChangingEmail || (isChangingPassword && credentialChangeNeedsStepUp)) {
      setPendingEmailChange({
        change: isChangingEmail ? 'email' : 'password',
        data: dataToSend,
        currentTheme,
        setErrors,
      });
      return;
    }

    await save(dataToSend, currentTheme, setErrors);
  };

  if (isLoading) {
    return <Page.Loading />;
  }

  const hasLockedRole = dataSSO?.isSSOLocked ?? false;
  const { email, firstname, lastname, username, preferedLanguage } = user ?? {};
  const initialData = {
    email: email ?? '',
    firstname: firstname ?? '',
    lastname: lastname ?? '',
    username: username ?? '',
    preferedLanguage,
    currentTheme,
    confirmPassword: '',
    currentPassword: '',
    password: '',
  };

  return (
    <>
      <Page.Main aria-busy={isSubmittingForm}>
        <Page.Title>
          {formatMessage({
            id: 'Settings.profile.form.section.head.title',
            defaultMessage: 'User profile',
          })}
        </Page.Title>
        <Form
          method="PUT"
          onSubmit={handleSubmit}
          initialValues={initialData}
          validationSchema={PROFILE_VALIDTION_SCHEMA}
        >
          {({ isSubmitting, modified }) => (
            <>
              <Layouts.Header
                title={getDisplayName(user)}
                primaryAction={
                  <Button
                    startIcon={<Check />}
                    loading={isSubmitting}
                    type="submit"
                    disabled={!modified}
                    fullWidth
                  >
                    {formatMessage({ id: 'global.save', defaultMessage: 'Save' })}
                  </Button>
                }
              />
              <Box paddingBottom={6}>
                <Layouts.Content>
                  <Flex direction="column" alignItems="stretch" gap={6}>
                    <UserInfoSection emailManagedByIdp={!hasLocalPassword} />
                    {!hasLockedRole && <PasswordSection />}
                    {!hasLockedRole && isMfaFeatureEnabled() && (
                      // The two-factor dialogs render through a portal, but React bubbles their
                      // submit events along the component tree, into this profile form. Stop them
                      // here so a dialog submit never saves the profile as well.
                      <Box onSubmit={stopSubmitPropagation}>
                        <TwoFactorSection />
                      </Box>
                    )}
                    <PreferencesSection localeNames={localeNames} />
                  </Flex>
                </Layouts.Content>
              </Box>
            </>
          )}
        </Form>
        <EmailChangeDialog
          open={pendingEmailChange !== null}
          onClose={() => setPendingEmailChange(null)}
          change={pendingEmailChange?.change}
          requiresStepUp={credentialChangeNeedsStepUp}
          initialPassword={pendingEmailChange?.data.currentPassword ?? ''}
          loading={isSubmittingForm}
          onConfirm={async ({ currentPassword, reauthToken }) => {
            if (!pendingEmailChange) {
              return undefined;
            }
            return save(
              { ...pendingEmailChange.data, currentPassword },
              pendingEmailChange.currentTheme,
              pendingEmailChange.setErrors,
              { fromEmailDialog: true, reauthToken }
            );
          }}
        />
        {isDesktop && process.env.NODE_ENV === 'development' && (
          <Box paddingBottom={6}>
            <Layouts.Content>
              <GuidedTourSection />
            </Layouts.Content>
          </Box>
        )}
      </Page.Main>
    </>
  );
};

const stopSubmitPropagation = (event: React.FormEvent) => {
  event.stopPropagation();
};

/* -------------------------------------------------------------------------------------------------
 * PasswordSection
 * -----------------------------------------------------------------------------------------------*/

const PasswordSection = () => {
  const { formatMessage } = useIntl();

  return (
    <Panel>
      <Typography variant="delta" tag="h2">
        {formatMessage({
          id: 'global.change-password',
          defaultMessage: 'Change password',
        })}
      </Typography>
      {[
        [
          {
            label: formatMessage({
              id: 'Auth.form.currentPassword.label',
              defaultMessage: 'Current Password',
            }),
            name: 'currentPassword',
            size: 6,
            type: 'password' as const,
          },
        ],
        [
          {
            autoComplete: 'new-password',
            label: formatMessage({
              id: 'global.password',
              defaultMessage: 'Password',
            }),
            name: 'password',
            size: 6,
            type: 'password' as const,
          },
          {
            autoComplete: 'new-password',
            label: formatMessage({
              id: 'Auth.form.confirmPassword.label',
              defaultMessage: 'Confirm Password',
            }),
            name: 'confirmPassword',
            size: 6,
            type: 'password' as const,
          },
        ],
      ].map((row) => (
        <Grid.Root key={row.map((field) => field.name).join('.')} gap={5}>
          {row.map(({ size, ...field }) => (
            <Grid.Item
              key={field.name}
              xs={12}
              m={6}
              col={size}
              direction="column"
              alignItems="stretch"
            >
              <InputRenderer {...field} />
            </Grid.Item>
          ))}
        </Grid.Root>
      ))}
    </Panel>
  );
};

/* -------------------------------------------------------------------------------------------------
 * PreferencesSection
 * -----------------------------------------------------------------------------------------------*/

interface PreferencesSectionProps {
  localeNames: Record<string, string>;
}

const PreferencesSection = ({ localeNames }: PreferencesSectionProps) => {
  const { formatMessage } = useIntl();
  const themesToDisplay = useTypedSelector((state) => state.admin_app.theme.availableThemes);

  return (
    <Panel>
      <Flex direction="column" alignItems="stretch" gap={1}>
        <Typography variant="delta" tag="h2">
          {formatMessage({
            id: 'Settings.profile.form.section.experience.title',
            defaultMessage: 'Experience',
          })}
        </Typography>
        <Typography>
          {formatMessage(
            {
              id: 'Settings.profile.form.section.experience.interfaceLanguageHelp',
              defaultMessage:
                'Preference changes will apply only to you. More information is available {here}.',
            },
            {
              here: (
                <Box
                  tag="a"
                  color="primary600"
                  target="_blank"
                  rel="noopener noreferrer"
                  href="https://docs.strapi.io/developer-docs/latest/development/admin-customization.html#locales"
                >
                  {formatMessage({
                    id: 'Settings.profile.form.section.experience.here',
                    defaultMessage: 'here',
                  })}
                </Box>
              ),
            }
          )}
        </Typography>
      </Flex>
      <Grid.Root gap={5}>
        {[
          {
            hint: formatMessage({
              id: 'Settings.profile.form.section.experience.interfaceLanguage.hint',
              defaultMessage: 'This will only display your own interface in the chosen language.',
            }),
            label: formatMessage({
              id: 'Settings.profile.form.section.experience.interfaceLanguage',
              defaultMessage: 'Interface language',
            }),
            name: 'preferedLanguage',
            options: Object.entries(localeNames).map(([value, label]) => ({
              label,
              value,
            })),
            placeholder: formatMessage({
              id: 'global.select',
              defaultMessage: 'Select',
            }),
            size: 6,
            type: 'enumeration' as const,
          },
          {
            hint: formatMessage({
              id: 'Settings.profile.form.section.experience.mode.hint',
              defaultMessage: 'Displays your interface in the chosen mode.',
            }),
            label: formatMessage({
              id: 'Settings.profile.form.section.experience.mode.label',
              defaultMessage: 'Interface mode',
            }),
            name: 'currentTheme',
            options: [
              {
                label: formatMessage({
                  id: 'Settings.profile.form.section.experience.mode.option-system-label',
                  defaultMessage: 'Use system settings',
                }),
                value: 'system',
              },
              ...themesToDisplay.map((theme) => ({
                label: formatMessage(
                  {
                    id: 'Settings.profile.form.section.experience.mode.option-label',
                    defaultMessage: '{name} mode',
                  },
                  {
                    name: formatMessage({
                      id: theme,
                      defaultMessage: upperFirst(theme),
                    }),
                  }
                ),
                value: theme,
              })),
            ],
            placeholder: formatMessage({
              id: 'app.components.Select.placeholder',
              defaultMessage: 'Select',
            }),
            size: 6,
            type: 'enumeration' as const,
          },
        ].map(({ size, ...field }) => (
          <Grid.Item
            key={field.name}
            xs={12}
            m={6}
            col={size}
            direction="column"
            alignItems="stretch"
          >
            <InputRenderer {...field} />
          </Grid.Item>
        ))}
      </Grid.Root>
    </Panel>
  );
};

/* -------------------------------------------------------------------------------------------------
 * UserInfoSection
 * -----------------------------------------------------------------------------------------------*/

interface UserInfoSectionProps {
  /** The account signs in through its identity provider, which matches it by email. */
  emailManagedByIdp?: boolean;
}

const UserInfoSection = ({ emailManagedByIdp = false }: UserInfoSectionProps) => {
  const { formatMessage } = useIntl();

  return (
    <Panel>
      <Typography variant="delta" tag="h2">
        {formatMessage({
          id: 'global.profile',
          defaultMessage: 'Profile',
        })}
      </Typography>
      <Grid.Root gap={5}>
        {[
          {
            label: formatMessage({
              id: 'Auth.form.firstname.label',
              defaultMessage: 'First name',
            }),
            name: 'firstname',
            required: true,
            size: 6,
            type: 'string' as const,
          },
          {
            label: formatMessage({
              id: 'Auth.form.lastname.label',
              defaultMessage: 'Last name',
            }),
            name: 'lastname',
            size: 6,
            type: 'string' as const,
          },
          {
            label: formatMessage({
              id: 'Auth.form.email.label',
              defaultMessage: 'Email',
            }),
            name: 'email',
            required: true,
            size: 6,
            type: 'email' as const,
            ...(emailManagedByIdp
              ? {
                  disabled: true,
                  hint: formatMessage({
                    id: 'Settings.profile.form.email.managedByIdp',
                    defaultMessage:
                      'Managed by your identity provider. Ask an administrator to change it.',
                  }),
                }
              : {}),
          },
          {
            label: formatMessage({
              id: 'Auth.form.username.label',
              defaultMessage: 'Username',
            }),
            name: 'username',
            size: 6,
            type: 'string' as const,
          },
        ].map(({ size, ...field }) => (
          <Grid.Item
            key={field.name}
            xs={12}
            m={6}
            col={size}
            direction="column"
            alignItems="stretch"
          >
            <InputRenderer {...field} />
          </Grid.Item>
        ))}
      </Grid.Root>
    </Panel>
  );
};

/* -------------------------------------------------------------------------------------------------
 * GuidedTourSection
 * -----------------------------------------------------------------------------------------------*/

const GuidedTourSection = () => {
  const { formatMessage } = useIntl();
  const { toggleNotification } = useNotification();
  const dispatch = useGuidedTour('ProfilePage', (s) => s.dispatch);

  const onClickReset = () => {
    dispatch({ type: 'reset_all_tours' });
    toggleNotification({
      type: 'success',
      message: formatMessage({
        id: 'tours.profile.notification.success.reset',
        defaultMessage: 'Guided tour reset',
      }),
    });
  };

  return (
    <Panel alignItems="start">
      <Flex direction="column" alignItems="start" gap={1}>
        <Typography variant="delta" tag="h2">
          {formatMessage({
            id: 'tours.profile.title',
            defaultMessage: 'Guided tour',
          })}
        </Typography>
        <Typography variant="pi">
          {formatMessage({
            id: 'tours.profile.description',
            defaultMessage: 'You can reset the guided tour at any time.',
          })}
        </Typography>
      </Flex>
      <Button variant="tertiary" onClick={onClickReset}>
        {formatMessage({
          id: 'tours.profile.reset',
          defaultMessage: 'Reset guided tour',
        })}
      </Button>
    </Panel>
  );
};

export { ProfilePage };
