import * as React from 'react';

import {
  Box,
  Button,
  Flex,
  Grid,
  Modal,
  Typography,
  Breadcrumbs,
  Crumb,
  VisuallyHidden,
} from '@strapi/design-system';
import { useIntl } from 'react-intl';
import * as yup from 'yup';

import { MFA_ERROR_CODES } from '../../../../../../../shared/utils/mfa-error-codes';
import { Form, type FormHelpers } from '../../../../../components/Form';
import { InputRenderer } from '../../../../../components/FormInputs/Renderer';
import { PluginFormFields } from '../../../../../components/PluginFormFields';
import { StepUpDialog } from '../../../../../components/StepUp/StepUpDialog';
import { UnsavedChangesModal } from '../../../../../components/UnsavedChangesModal';
import { useNotification } from '../../../../../features/Notifications';
import { useStrapiApp } from '../../../../../features/StrapiApp';
import { useAPIErrorHandler } from '../../../../../hooks/useAPIErrorHandler';
import { useEnterprise } from '../../../../../hooks/useEnterprise';
import { useMfaErrorMessage } from '../../../../../hooks/useMfaErrorMessage';
import { useGetMfaStatusQuery } from '../../../../../services/mfa';
import { useCreateUserMutation } from '../../../../../services/users';
import { FormLayoutInputProps } from '../../../../../types/forms';
import { isBaseQueryError } from '../../../../../utils/baseQuery';
import { isMfaFeatureEnabled } from '../../../../../utils/mfaFeature';
import { translatedErrors } from '../../../../../utils/translatedErrors';

import { MagicLinkCE } from './MagicLinkCE';
import { SelectRoles } from './SelectRoles';

import type { PluginInputValues } from '../../../../../../../shared/contracts/shared';
import type { Data } from '@strapi/types';

interface ModalFormProps {
  onToggle: () => void;
}

type FormLayout = FormLayoutInputProps[][];

const ModalForm = ({ onToggle }: ModalFormProps) => {
  const [currentStep, setStep] = React.useState<keyof typeof STEPPER>('create');
  const [createdUserValues, setCreatedUserValues] = React.useState<InitialData>();
  const [registrationToken, setRegistrationToken] = React.useState('');
  const { formatMessage } = useIntl();
  const { toggleNotification } = useNotification();
  const formFields = useStrapiApp('ModalForm', (state) => state.formFields);
  const {
    _unstableFormatAPIError: formatAPIError,
    _unstableFormatValidationErrors: formatValidationErrors,
  } = useAPIErrorHandler();
  const toMfaMessage = useMfaErrorMessage();
  const roleLayout = useEnterprise<FormLayout, FormLayout, FormLayout>(
    ROLE_LAYOUT,
    async () =>
      (
        await import('../../../../../../../ee/admin/src/pages/SettingsPage/pages/Users/components/ModalForm')
      ).ROLE_LAYOUT,
    {
      combine(ceRoles, eeRoles) {
        return [...ceRoles, ...eeRoles];
      },

      defaultValue: [],
    }
  );

  const initialValues = useEnterprise<InitialData>(
    FORM_INITIAL_VALUES,
    async () =>
      (
        await import('../../../../../../../ee/admin/src/pages/SettingsPage/pages/Users/components/ModalForm')
      ).FORM_INITIAL_VALUES,
    {
      combine(ceValues, eeValues) {
        return {
          ...ceValues,
          ...eeValues,
        };
      },

      defaultValue: FORM_INITIAL_VALUES,
    }
  );
  const MagicLink = useEnterprise(
    MagicLinkCE,
    async () =>
      (
        await import('../../../../../../../ee/admin/src/pages/SettingsPage/pages/Users/components/MagicLinkEE')
      ).MagicLinkEE
  );

  const [createUser] = useCreateUserMutation();

  // With two-factor authentication on, an admin who has a second factor, or no local password,
  // steps up (`users.create`) before creating a user, as before a role change or a new invitation
  // link. A 404 (the server's kill switch) leaves `mfaStatus` undefined: no step-up.
  const mfaFeature = isMfaFeatureEnabled();
  const { data: mfaStatus } = useGetMfaStatusQuery(undefined, { skip: !mfaFeature });
  const needsStepUp =
    mfaFeature && mfaStatus !== undefined && (mfaStatus.enabled || !mfaStatus.hasLocalPassword);
  const [pendingInvite, setPendingInvite] = React.useState<{
    body: InitialData;
    setErrors: FormHelpers<InitialData>['setErrors'];
  } | null>(null);

  const headerTitle = formatMessage({
    id: 'Settings.permissions.users.create',
    defaultMessage: 'Invite new user',
  });

  /**
   * Creates the user. Resolves a message when the request was refused for another reason than the
   * form's fields, like `StepUpDialog`'s `onConfirm`; field errors go on the form.
   */
  const send = async (
    body: InitialData,
    setErrors: FormHelpers<InitialData>['setErrors'],
    reauthToken?: string
  ): Promise<string | undefined> => {
    const res = await createUser({
      ...body,
      roles: body.roles ?? [],
      reauthToken,
    });

    if ('data' in res) {
      // NOTE: when enabling SSO, the user doesn't have to register and the token is undefined
      if (res.data.registrationToken) {
        setRegistrationToken(res.data.registrationToken);
      }

      // The user now exists, so what the form shows is saved and closing must not warn.
      setCreatedUserValues(body);
      goNext();
      return undefined;
    }

    // The status had not loaded, or changed since: the server asks for the step-up instead
    if (
      !reauthToken &&
      isBaseQueryError(res.error) &&
      (res.error.details as { code?: unknown } | undefined)?.code ===
        MFA_ERROR_CODES.REAUTH_REQUIRED
    ) {
      setPendingInvite({ body, setErrors });
      return undefined;
    }

    // Field errors go on the form, which the dialog would hide; anything else is retried in the
    // dialog with a new step-up when there is one
    const fieldErrors =
      isBaseQueryError(res.error) && res.error.name === 'ValidationError'
        ? formatValidationErrors(res.error)
        : {};
    if (Object.keys(fieldErrors).length > 0) {
      setErrors(fieldErrors);
      setPendingInvite(null);
    } else if (reauthToken) {
      return toMfaMessage(res.error);
    }

    toggleNotification({ type: 'danger', message: formatAPIError(res.error) });
    return undefined;
  };

  const handleSubmit = async (body: InitialData, { setErrors }: FormHelpers<InitialData>) => {
    if (needsStepUp) {
      setPendingInvite({ body, setErrors });
      return;
    }

    await send(body, setErrors);
  };

  const goNext = () => {
    if (next) {
      setStep(next);
    } else {
      onToggle();
    }
  };

  const { buttonSubmitLabel, isDisabled, next } = STEPPER[currentStep];

  // block rendering until the EE component is fully loaded
  if (!MagicLink) {
    return null;
  }

  return (
    // The list page only mounts this component while the modal is open.
    <UnsavedChangesModal
      open
      onOpenChange={(open) => {
        if (!open) {
          onToggle();
        }
      }}
    >
      <Modal.Content>
        <Modal.Header>
          <VisuallyHidden>
            <Modal.Title>{headerTitle}</Modal.Title>
          </VisuallyHidden>
          {/**
           * TODO: this is not semantically correct and should be amended.
           */}
          <Breadcrumbs label={headerTitle}>
            <Crumb isCurrent>{headerTitle}</Crumb>
          </Breadcrumbs>
        </Modal.Header>
        <Form
          method={currentStep === 'create' ? 'POST' : 'PUT'}
          initialValues={createdUserValues ?? initialValues ?? {}}
          onSubmit={handleSubmit}
          validationSchema={
            formFields.replaces('user', 'roles') ? REPLACED_ROLES_SCHEMA : FORM_SCHEMA
          }
        >
          {({ isSubmitting }) => {
            return (
              <>
                <Modal.Body>
                  <Flex direction="column" alignItems="stretch" gap={6}>
                    {currentStep !== 'create' && (
                      <MagicLink registrationToken={registrationToken} />
                    )}
                    <Box>
                      <Typography variant="beta" tag="h2">
                        {formatMessage({
                          id: 'app.components.Users.ModalCreateBody.block-title.details',
                          defaultMessage: 'User details',
                        })}
                      </Typography>
                      <Box paddingTop={4}>
                        <Flex direction="column" alignItems="stretch" gap={1}>
                          <Grid.Root gap={5}>
                            {FORM_LAYOUT.map((row) => {
                              return row.map(({ size, ...field }) => {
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
                                      disabled={isDisabled}
                                      label={formatMessage(field.label)}
                                      placeholder={formatMessage(field.placeholder)}
                                    />
                                  </Grid.Item>
                                );
                              });
                            })}
                          </Grid.Root>
                        </Flex>
                      </Box>
                    </Box>
                    <Box>
                      <Typography variant="beta" tag="h2">
                        {formatMessage({
                          id: 'global.roles',
                          defaultMessage: "User's role",
                        })}
                      </Typography>
                      <Box paddingTop={4}>
                        <Grid.Root gap={5}>
                          {formFields.replaces('user', 'roles') ? null : (
                            <Grid.Item col={6} xs={12} direction="column" alignItems="stretch">
                              <SelectRoles disabled={isDisabled} />
                            </Grid.Item>
                          )}
                          {roleLayout.map((row) => {
                            return row.map(({ size, ...field }) => {
                              return (
                                <Grid.Item
                                  key={field.name}
                                  col={size}
                                  direction="column"
                                  alignItems="stretch"
                                >
                                  <InputRenderer
                                    {...field}
                                    disabled={isDisabled}
                                    label={formatMessage(field.label)}
                                    placeholder={
                                      field.placeholder
                                        ? formatMessage(field.placeholder)
                                        : undefined
                                    }
                                    hint={field.hint ? formatMessage(field.hint) : undefined}
                                  />
                                </Grid.Item>
                              );
                            });
                          })}
                          <PluginFormFields form="user" disabled={isDisabled} />
                        </Grid.Root>
                      </Box>
                    </Box>
                  </Flex>
                </Modal.Body>
                <Modal.Footer>
                  <Modal.Close>
                    <Button variant="tertiary" type="button">
                      {formatMessage({
                        id: 'app.components.Button.cancel',
                        defaultMessage: 'Cancel',
                      })}
                    </Button>
                  </Modal.Close>
                  {currentStep === 'create' ? (
                    <Button type="submit" loading={isSubmitting}>
                      {formatMessage(buttonSubmitLabel)}
                    </Button>
                  ) : (
                    <Button type="button" loading={isSubmitting} onClick={onToggle}>
                      {formatMessage(buttonSubmitLabel)}
                    </Button>
                  )}
                </Modal.Footer>
              </>
            );
          }}
        </Form>
        {(needsStepUp || pendingInvite !== null) && (
          <StepUpDialog
            open={pendingInvite !== null}
            onClose={() => setPendingInvite(null)}
            action="users.create"
            variant="default"
            iconTone="primary"
            confirmLabel={formatMessage(STEPPER.create.buttonSubmitLabel)}
            onConfirm={async (reauthToken) => {
              if (!pendingInvite) {
                return undefined;
              }
              const message = await send(pendingInvite.body, pendingInvite.setErrors, reauthToken);
              if (!message) {
                setPendingInvite(null);
              }
              return message;
            }}
          >
            <Typography>
              {formatMessage({
                id: 'app.components.Users.ModalForm.stepUp',
                defaultMessage:
                  'The new user gets the roles you selected and, unless they sign in with SSO, an invitation link. Confirm it is you to invite them.',
              })}
            </Typography>
          </StepUpDialog>
        )}
      </Modal.Content>
    </UnsavedChangesModal>
  );
};

interface InitialData {
  firstname?: string;
  lastname?: string;
  email?: string;
  roles?: Data.ID[];
  useSSORegistration?: boolean;
  plugins?: PluginInputValues;
}

const FORM_INITIAL_VALUES = {
  firstname: '',
  lastname: '',
  email: '',
  roles: [],
};

const ROLE_LAYOUT: FormLayout = [];

const FORM_LAYOUT = [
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
  ],
] satisfies FormLayout;

const FORM_SCHEMA = yup.object().shape({
  firstname: yup
    .string()
    .trim()
    .required({
      id: translatedErrors.required.id,
      defaultMessage: 'This field is required',
    })
    .nullable(),
  lastname: yup.string(),
  email: yup
    .string()
    .email(translatedErrors.email)
    .required({
      id: translatedErrors.required.id,
      defaultMessage: 'This field is required',
    })
    .nullable(),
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
const REPLACED_ROLES_SCHEMA = FORM_SCHEMA.shape({ roles: yup.array() });

const STEPPER = {
  create: {
    buttonSubmitLabel: {
      id: 'app.containers.Users.ModalForm.footer.button-success',
      defaultMessage: 'Invite user',
    },
    isDisabled: false,
    next: 'magic-link',
  },
  'magic-link': {
    buttonSubmitLabel: { id: 'global.finish', defaultMessage: 'Finish' },
    isDisabled: true,
    next: null,
  },
} as const;

export { ModalForm };
export type { InitialData };
