import * as yup from 'yup';

import { translatedErrors } from '../../../../../utils/translatedErrors';

/**
 * @description This needs wrapping in `yup.object().shape()` before use.
 */
const COMMON_USER_SCHEMA = {
  firstname: yup.string().trim().required({
    id: translatedErrors.required.id,
    defaultMessage: 'This field is required',
  }),
  lastname: yup.string().nullable(),
  email: yup.string().email(translatedErrors.email).lowercase().required({
    id: translatedErrors.required.id,
    defaultMessage: 'This field is required',
  }),
  /**
   * An emptied username is sent as `null` so the API clears it. `undefined` would be
   * dropped from the request body and the previous username would be kept.
   */
  username: yup
    .string()
    .transform((value) => (value === '' ? null : value))
    .nullable(),
  password: yup
    .string()
    .transform((value) => (value === '' || value === null ? undefined : value))
    .nullable()
    .min(8, {
      ...translatedErrors.minLength,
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
        id: 'components.Input.error.contain.lowercase',
        defaultMessage: 'Password must contain at least one lowercase character',
      },
      (value) => {
        if (!value) return true;
        return /[a-z]/.test(value);
      }
    )
    .test(
      'uppercase',
      {
        id: 'components.Input.error.contain.uppercase',
        defaultMessage: 'Password must contain at least one uppercase character',
      },
      (value) => {
        if (!value) return true;
        return /[A-Z]/.test(value);
      }
    )
    .test(
      'number',
      {
        id: 'components.Input.error.contain.number',
        defaultMessage: 'Password must contain at least one number',
      },
      (value) => {
        if (!value) return true;
        return /\d/.test(value);
      }
    ),
  confirmPassword: yup
    .string()
    .transform((value) => (value === '' ? null : value))
    .nullable()
    .min(8, {
      ...translatedErrors.minLength,
      values: { min: 8 },
    })
    .oneOf([yup.ref('password'), null], {
      id: 'components.Input.error.password.noMatch',
      defaultMessage: 'Passwords must match',
    })
    .when('password', (password, passSchema) => {
      return password
        ? passSchema
            .required({
              id: translatedErrors.required.id,
              defaultMessage: 'This field is required',
            })
            .nullable()
        : passSchema;
    }),
};

export { COMMON_USER_SCHEMA };
