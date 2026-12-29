import * as React from 'react';

import { Box, Button, Flex, Grid, Typography, Link } from '@strapi/design-system';
import omit from 'lodash/omit';
import { useIntl, type IntlShape, type MessageDescriptor, type PrimitiveType } from 'react-intl';
import { NavLink, Navigate, useNavigate, useMatch, useLocation } from 'react-router-dom';
import { styled } from 'styled-components';
import * as yup from 'yup';
import { ValidationError } from 'yup';

import {
  Register as RegisterUser,
  RegisterAdmin,
} from '../../../../../shared/contracts/authentication';
import { Form, FormHelpers } from '../../../components/Form';
import { InputRenderer } from '../../../components/FormInputs/Renderer';
import { useNpsSurveySettings } from '../../../components/NpsSurvey';
import { Logo } from '../../../components/UnauthenticatedLogo';
import { useTypedDispatch } from '../../../core/store/hooks';
import { useNotification } from '../../../features/Notifications';
import { useTracking } from '../../../features/Tracking';
import { useAPIErrorHandler } from '../../../hooks/useAPIErrorHandler';
import { LayoutContent, UnauthenticatedLayout } from '../../../layouts/UnauthenticatedLayout';
import {
  useGetRegistrationInfoQuery,
  useRegisterAdminMutation,
  useRegisterUserMutation,
} from '../../../services/auth';
import { isBaseQueryError } from '../../../utils/baseQuery';
import { getOrCreateDeviceId } from '../../../utils/deviceId';
import { establishAdminSession } from '../../../utils/establishAdminSession';
import { getByteSize } from '../../../utils/strings';
import { translatedErrors } from '../../../utils/translatedErrors';

// Admin user `email`, `firstname` and `lastname` are stored as varchar(255)
const USER_TEXT_MAX_LENGTH = 255;

const maxLengthMessage = {
  id: translatedErrors.maxLength.id,
  defaultMessage: 'The value is too long (max: {max}).',
  values: { max: USER_TEXT_MAX_LENGTH },
};

const REGISTER_USER_SCHEMA = yup.object().shape({
  firstname: yup
    .string()
    .trim()
    .max(USER_TEXT_MAX_LENGTH, maxLengthMessage)
    .required(translatedErrors.required)
    .nullable(),
  lastname: yup.string().max(USER_TEXT_MAX_LENGTH, maxLengthMessage).nullable(),
  password: yup
    .string()
    .min(8, {
      id: translatedErrors.minLength.id,
      defaultMessage: 'Password must be at least 8 characters',
      values: { min: 8 },
    })
    .test(
      'max-bytes',
      {
        id: 'components.Input.error.contain.maxBytes',
        defaultMessage: 'Password must be less than 73 bytes',
      },
      function (value) {
        if (!value || typeof value !== 'string') return true; // validated elsewhere

        const byteSize = getByteSize(value);
        return byteSize <= 72;
      }
    )
    .test(
      'lowercase',
      {
        message: {
          id: 'components.Input.error.contain.lowercase',
          defaultMessage: 'Password must contain at least 1 lowercase letter',
        },
      },
      (value) => {
        if (!value) return true;
        return /[a-z]/.test(value);
      }
    )
    .test(
      'uppercase',
      {
        message: {
          id: 'components.Input.error.contain.uppercase',
          defaultMessage: 'Password must contain at least 1 uppercase letter',
        },
      },
      (value) => {
        if (!value) return true;
        return /[A-Z]/.test(value);
      }
    )
    .test(
      'number',
      {
        message: {
          id: 'components.Input.error.contain.number',
          defaultMessage: 'Password must contain at least 1 number',
        },
      },
      (value) => {
        if (!value) return true;
        return /\d/.test(value);
      }
    )
    .required({
      id: translatedErrors.required.id,
      defaultMessage: 'Password is required',
    })
    .nullable(),
  confirmPassword: yup
    .string()
    .required({
      id: translatedErrors.required.id,
      defaultMessage: 'Confirm password is required',
    })
    .oneOf([yup.ref('password'), null], {
      id: 'components.Input.error.password.noMatch',
      defaultMessage: 'Passwords must match',
    })
    .nullable(),
  registrationToken: yup.string().required({
    id: translatedErrors.required.id,
    defaultMessage: 'Registration token is required',
  }),
});

const REGISTER_ADMIN_SCHEMA = yup.object().shape({
  firstname: yup
    .string()
    .trim()
    .max(USER_TEXT_MAX_LENGTH, maxLengthMessage)
    .required({
      id: translatedErrors.required.id,
      defaultMessage: 'Firstname is required',
    })
    .nullable(),
  lastname: yup.string().max(USER_TEXT_MAX_LENGTH, maxLengthMessage).nullable(),
  password: yup
    .string()
    .min(8, {
      id: translatedErrors.minLength.id,
      defaultMessage: 'Password must be at least 8 characters',
      values: { min: 8 },
    })
    .test(
      'max-bytes',
      {
        id: 'components.Input.error.contain.maxBytes',
        defaultMessage: 'Password must be less than 73 bytes',
      },
      function (value) {
        if (!value) return true;
        return new TextEncoder().encode(value).length <= 72;
      }
    )
    .test(
      'lowercase',
      {
        message: {
          id: 'components.Input.error.contain.lowercase',
          defaultMessage: 'Password must contain at least 1 lowercase letter',
        },
      },
      (value) => {
        if (!value) return true;
        return /[a-z]/.test(value);
      }
    )
    .test(
      'uppercase',
      {
        message: {
          id: 'components.Input.error.contain.uppercase',
          defaultMessage: 'Password must contain at least 1 uppercase letter',
        },
      },
      (value) => {
        if (!value) return true;
        return /[A-Z]/.test(value);
      }
    )
    .test(
      'number',
      {
        message: {
          id: 'components.Input.error.contain.number',
          defaultMessage: 'Password must contain at least 1 number',
        },
      },
      (value) => {
        if (!value) return true;
        return /\d/.test(value);
      }
    )
    .required({
      id: translatedErrors.required.id,
      defaultMessage: 'Password is required',
    })
    .nullable(),
  confirmPassword: yup
    .string()
    .required({
      id: translatedErrors.required.id,
      defaultMessage: 'Confirm password is required',
    })
    .nullable()
    .oneOf([yup.ref('password'), null], {
      id: 'components.Input.error.password.noMatch',
      defaultMessage: 'Passwords must match',
    }),
  email: yup
    .string()
    .email({
      id: translatedErrors.email.id,
      defaultMessage: 'Not a valid email',
    })
    .strict()
    .lowercase({
      id: translatedErrors.lowercase.id,
      defaultMessage: 'Email must be lowercase',
    })
    .max(USER_TEXT_MAX_LENGTH, maxLengthMessage)
    .required({
      id: translatedErrors.required.id,
      defaultMessage: 'Email is required',
    })
    .nullable(),
});

interface RegisterProps {
  hasAdmin?: boolean;
}

interface RegisterFormValues {
  firstname: string;
  lastname: string;
  email: string;
  password: string;
  confirmPassword: string;
  registrationToken: string | undefined;
  news: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && !Array.isArray(value) && value !== null;
};

/**
 * Validation messages can carry the values needed to interpolate their placeholders, e.g.
 * `components.Input.error.validation.minLength` ("The value is too short (min: {min}).").
 */
type TranslationMessage = MessageDescriptor & { values?: Record<string, PrimitiveType> };

const isMessageDescriptor = (value: unknown): value is TranslationMessage => {
  return (
    isRecord(value) && typeof value.id === 'string' && typeof value.defaultMessage === 'string'
  );
};

/**
 * @description Turns a yup validation message into a displayable string. The message can be a
 * plain string, a descriptor, or a descriptor wrapped in `{ message }` / `{ errors: [] }`.
 *
 * `values` is forwarded to `formatMessage`, otherwise react-intl cannot interpolate placeholders
 * such as the `{min}` of `components.Input.error.validation.minLength` and renders the raw
 * pattern instead. See strapi/strapi#19030.
 */
export const formatValidationMessage = (
  msg: unknown,
  formatMessage: IntlShape['formatMessage']
): string => {
  const format = ({ values, ...message }: TranslationMessage) => formatMessage(message, values);

  try {
    if (msg === undefined || msg === null) return '';
    if (typeof msg === 'string') return msg;
    // Direct descriptor
    if (isMessageDescriptor(msg)) return format(msg);
    // Wrapped descriptor: { message: { id, defaultMessage } }
    if (isRecord(msg) && isMessageDescriptor(msg.message)) {
      return format(msg.message);
    }
    // errors array: [{ id, defaultMessage }]
    if (isRecord(msg) && Array.isArray(msg.errors) && msg.errors.length > 0) {
      const first = msg.errors[0];
      if (typeof first === 'string') return first;
      if (isMessageDescriptor(first)) return format(first);
    }
    // fallback to defaultMessage if present
    if (isRecord(msg) && typeof msg.defaultMessage === 'string') {
      return msg.defaultMessage;
    }
    return String(msg);
  } catch {
    return String(msg);
  }
};

const Register = ({ hasAdmin }: RegisterProps) => {
  const { toggleNotification } = useNotification();
  const navigate = useNavigate();
  const [submitCount, setSubmitCount] = React.useState(0);
  const [apiError, setApiError] = React.useState<string>();
  const { trackUsage } = useTracking();
  const { formatMessage } = useIntl();
  const { search: searchString } = useLocation();
  const query = React.useMemo(() => new URLSearchParams(searchString), [searchString]);
  const match = useMatch('/auth/:authType');
  const {
    _unstableFormatAPIError: formatAPIError,
    _unstableFormatValidationErrors: formatValidationErrors,
  } = useAPIErrorHandler();
  const { setNpsSurveySettings } = useNpsSurveySettings();

  const registrationToken = query.get('registrationToken');
  // Once registration succeeds the token is consumed. Skipping here stops the
  // session reset from refetching registration-info and toasting that 400.
  const [hasRegistered, setHasRegistered] = React.useState(false);
  const pendingRegistrationRef = React.useRef<{
    token: string;
    news: boolean;
    hasAdmin?: boolean;
  } | null>(null);

  const { data: userInfo, error } = useGetRegistrationInfoQuery(registrationToken as string, {
    skip: !registrationToken || hasRegistered,
  });

  React.useEffect(() => {
    if (error) {
      const message: string = isBaseQueryError(error)
        ? formatAPIError(error)
        : (error.message ?? '');

      toggleNotification({
        type: 'danger',
        message,
      });

      navigate(`/auth/oops?info=${encodeURIComponent(message)}`);
    }
  }, [error, formatAPIError, navigate, toggleNotification]);

  const dispatch = useTypedDispatch();

  // The reset re-renders subscribed queries before a setState in the submit
  // handler is committed, so establish the session only after this skip has
  // unsubscribed registration-info.
  React.useEffect(() => {
    const pending = pendingRegistrationRef.current;
    if (!hasRegistered || !pending) {
      return;
    }

    pendingRegistrationRef.current = null;
    establishAdminSession(dispatch, { token: pending.token });

    if (pending.news) {
      // Only enable EE survey if user accepted the newsletter
      setNpsSurveySettings((s) => ({ ...s, enabled: true }));

      navigate({
        pathname: '/usecase',
        search: `?hasAdmin=${pending.hasAdmin}`,
      });
    } else {
      navigate('/');
    }
  }, [dispatch, hasRegistered, navigate, setNpsSurveySettings]);

  const [registerAdmin] = useRegisterAdminMutation();
  const [registerUser] = useRegisterUserMutation();

  const handleRegisterAdmin = async (
    { news, ...body }: RegisterAdmin.Request['body'] & { news: boolean },
    setFormErrors: FormHelpers<RegisterFormValues>['setErrors']
  ) => {
    const res = await registerAdmin({ ...body, deviceId: getOrCreateDeviceId() });

    if ('data' in res) {
      pendingRegistrationRef.current = { token: res.data.token, news, hasAdmin: true };
      setHasRegistered(true);
    } else {
      if (isBaseQueryError(res.error)) {
        trackUsage('didNotCreateFirstAdmin');

        if (res.error.name === 'ValidationError') {
          setFormErrors(formatValidationErrors(res.error));
          return;
        }

        setApiError(formatAPIError(res.error));
      }
    }
  };

  const handleRegisterUser = async (
    { news, ...body }: RegisterUser.Request['body'] & { news: boolean },
    setFormErrors: FormHelpers<RegisterFormValues>['setErrors']
  ) => {
    const res = await registerUser({ ...body, deviceId: getOrCreateDeviceId() });

    if ('data' in res) {
      pendingRegistrationRef.current = { token: res.data.token, news, hasAdmin };
      setHasRegistered(true);
    } else {
      if (isBaseQueryError(res.error)) {
        trackUsage('didNotCreateFirstAdmin');

        if (res.error.name === 'ValidationError') {
          setFormErrors(formatValidationErrors(res.error));
          return;
        }

        setApiError(formatAPIError(res.error));
      }
    }
  };

  if (
    !match ||
    (match.params.authType !== 'register' && match.params.authType !== 'register-admin')
  ) {
    return <Navigate to="/" />;
  }

  const isAdminRegistration = match.params.authType === 'register-admin';

  const schema = isAdminRegistration ? REGISTER_ADMIN_SCHEMA : REGISTER_USER_SCHEMA;

  return (
    <UnauthenticatedLayout>
      <LayoutContent>
        <Flex direction="column" alignItems="center" gap={3}>
          <Logo />

          <Typography tag="h1" variant="alpha" textAlign="center">
            {formatMessage({
              id: 'Auth.form.welcome.title',
              defaultMessage: 'Welcome to Strapi!',
            })}
          </Typography>
          <Typography variant="epsilon" textColor="neutral600" textAlign="center">
            {formatMessage({
              id: 'Auth.form.register.subtitle',
              defaultMessage:
                'Credentials are only used to authenticate in Strapi. All saved data will be stored in your database.',
            })}
          </Typography>
          {apiError ? (
            <Typography id="global-form-error" role="alert" tabIndex={-1} textColor="danger600">
              {apiError}
            </Typography>
          ) : null}
        </Flex>
        <Form
          method="POST"
          initialValues={
            {
              firstname: userInfo?.firstname || '',
              lastname: userInfo?.lastname || '',
              email: userInfo?.email || '',
              password: '',
              confirmPassword: '',
              registrationToken: registrationToken || undefined,
              news: false,
            } satisfies RegisterFormValues
          }
          onSubmit={async (data, helpers) => {
            const normalizedData = normalizeData(data);

            try {
              await schema.validate(normalizedData, { abortEarly: false });

              if (submitCount > 0 && isAdminRegistration) {
                trackUsage('didSubmitWithErrorsFirstAdmin', { count: submitCount.toString() });
              }

              if (normalizedData.registrationToken) {
                handleRegisterUser(
                  {
                    userInfo: omit(normalizedData, [
                      'registrationToken',
                      'confirmPassword',
                      'email',
                      'news',
                    ]),
                    registrationToken: normalizedData.registrationToken,
                    news: normalizedData.news,
                  },
                  helpers.setErrors
                );
              } else {
                await handleRegisterAdmin(
                  omit(normalizedData, ['registrationToken', 'confirmPassword']),
                  helpers.setErrors
                );
              }
            } catch (err) {
              if (err instanceof ValidationError) {
                const computed = err.inner.reduce<Record<string, string>>(
                  (acc, { message, path }) => {
                    if (!path) return acc;
                    acc[path] = formatValidationMessage(message, formatMessage);
                    return acc;
                  },
                  {}
                );

                helpers.setErrors(computed);
              }

              setSubmitCount(submitCount + 1);
            }
          }}
        >
          <Flex direction="column" alignItems="stretch" gap={6} marginTop={7}>
            <Grid.Root gap={4}>
              {[
                {
                  label: formatMessage({
                    id: 'Auth.form.firstname.label',
                    defaultMessage: 'Firstname',
                  }),
                  name: 'firstname',
                  required: true,
                  size: 6,
                  type: 'string' as const,
                },
                {
                  label: formatMessage({
                    id: 'Auth.form.lastname.label',
                    defaultMessage: 'Lastname',
                  }),
                  name: 'lastname',
                  size: 6,
                  type: 'string' as const,
                },
                {
                  disabled: !isAdminRegistration,
                  label: formatMessage({
                    id: 'Auth.form.email.label',
                    defaultMessage: 'Email',
                  }),
                  name: 'email',
                  required: true,
                  size: 12,
                  type: 'email' as const,
                },
                {
                  hint: formatMessage({
                    id: 'Auth.form.password.hint',
                    defaultMessage:
                      'Must be at least 8 characters, 1 uppercase, 1 lowercase & 1 number',
                  }),
                  label: formatMessage({
                    id: 'global.password',
                    defaultMessage: 'Password',
                  }),
                  name: 'password',
                  required: true,
                  size: 12,
                  type: 'password' as const,
                },
                {
                  label: formatMessage({
                    id: 'Auth.form.confirmPassword.label',
                    defaultMessage: 'Confirm Password',
                  }),
                  name: 'confirmPassword',
                  required: true,
                  size: 12,
                  type: 'password' as const,
                },
                {
                  label: formatMessage(
                    {
                      id: 'Auth.form.register.news.label',
                      defaultMessage:
                        'Keep me updated about new features & upcoming improvements (by doing this you accept the {terms} and the {policy}).',
                    },
                    {
                      terms: (
                        <A
                          key="terms"
                          target="_blank"
                          href="https://strapi.io/terms"
                          rel="noreferrer"
                        >
                          {formatMessage({
                            id: 'Auth.privacy-policy-agreement.terms',
                            defaultMessage: 'terms',
                          })}
                        </A>
                      ),
                      policy: (
                        <A
                          key="policy"
                          target="_blank"
                          href="https://strapi.io/privacy"
                          rel="noreferrer"
                        >
                          {formatMessage({
                            id: 'Auth.privacy-policy-agreement.policy',
                            defaultMessage: 'policy',
                          })}
                        </A>
                      ),
                    }
                  ),
                  name: 'news',
                  size: 12,
                  type: 'checkbox' as const,
                },
              ].map(({ size, ...field }) => (
                <Grid.Item
                  key={field.name}
                  xs={12}
                  m={size}
                  direction="column"
                  alignItems="stretch"
                >
                  <InputRenderer {...field} />
                </Grid.Item>
              ))}
            </Grid.Root>
            <Button fullWidth size="L" type="submit">
              {formatMessage({
                id: 'Auth.form.button.register',
                defaultMessage: "Let's start",
              })}
            </Button>
          </Flex>
        </Form>
        {match?.params.authType === 'register' && (
          <Box paddingTop={4}>
            <Flex justifyContent="center">
              <Link tag={NavLink} to="/auth/login">
                {formatMessage({
                  id: 'Auth.link.signin.account',
                  defaultMessage: 'Already have an account?',
                })}
              </Link>
            </Flex>
          </Box>
        )}
      </LayoutContent>
    </UnauthenticatedLayout>
  );
};

type StringKeys<T> = {
  [K in keyof T]: T[K] extends string | undefined ? K : never;
}[keyof T];

/**
 * @description Trims all values but the password & sets lastName to null if it's a falsey value.
 */
function normalizeData(data: RegisterFormValues) {
  return Object.entries(data).reduce(
    (acc, [key, value]) => {
      type PasswordKeys = Extract<keyof RegisterFormValues, 'password' | 'confirmPassword'>;
      type RegisterFormStringValues = Exclude<
        keyof Pick<RegisterFormValues, StringKeys<RegisterFormValues>>,
        PasswordKeys
      >;

      if (!['password', 'confirmPassword'].includes(key) && typeof value === 'string') {
        acc[key as RegisterFormStringValues] = value.trim();

        if (key === 'lastname') {
          acc[key] = value || undefined;
        }
      } else {
        acc[key as PasswordKeys] = value;
      }

      return acc;
    },
    {} as {
      firstname: string;
      lastname: string | undefined;
      email: string;
      password: string;
      confirmPassword: string;
      registrationToken: string | undefined;
      news: boolean;
    }
  );
}

const A = styled.a`
  color: ${({ theme }) => theme.colors.primary600};
`;

export { Register };
export type { RegisterProps };
