import { yup, validateYupSchema } from '@strapi/utils';

import { STEP_UP_ACTIONS } from '../../../../shared/contracts/mfa';

/**
 * `code`'s `max(32)` is loose so a TOTP code and a dash-typed recovery code both pass. No
 * `.trim()` anywhere: under `strict: true` yup's `.trim()` asserts rather than transforms, so it
 * would reject a pasted code instead of cleaning it -- the handlers trim. `deviceId`/`rememberMe`
 * mirror `/login`'s schema, or `.noUnknown()` rejects a body `issueSession` legitimately reads.
 */
const mfaLoginSchema = yup
  .object()
  .shape({
    challengeToken: yup.string().max(64).required(),
    code: yup.string().min(6).max(32).required(),
    deviceId: yup.string().uuid().optional(),
    rememberMe: yup.boolean().optional(),
    trustDevice: yup.boolean().optional(),
  })
  .required()
  .noUnknown();

export const validateMfaLoginInput = validateYupSchema(mfaLoginSchema);

const mfaWebauthnOptionsSchema = yup
  .object()
  .shape({
    challengeToken: yup.string().max(64).required(),
  })
  .required()
  .noUnknown();

/** `assertion` is left to `@simplewebauthn/server`: re-declaring the WebAuthn response shape here
 * would reject fields a future revision adds. */
const mfaWebauthnLoginSchema = yup
  .object()
  .shape({
    challengeToken: yup.string().max(64).required(),
    assertion: yup.object().required(),
    trustDevice: yup.boolean().optional(),
    deviceId: yup.string().uuid().optional(),
    rememberMe: yup.boolean().optional(),
  })
  .required()
  .noUnknown();

export const validateMfaWebauthnOptionsInput = validateYupSchema(mfaWebauthnOptionsSchema);
export const validateMfaWebauthnLoginInput = validateYupSchema(mfaWebauthnLoginSchema);

/**
 * The body of a request that spends a step-up token: nothing. The proof travels in the
 * `X-Strapi-Reauth` header, and a body that still carries a password or a code is refused rather
 * than silently ignored.
 */
const emptySchema = yup.object().shape({}).noUnknown();

const codeOnlySchema = yup
  .object()
  .shape({ code: yup.string().min(6).max(32).required() })
  .required()
  .noUnknown();

const subjectIdSchema = yup
  .mixed<string | number>()
  .test(
    'user-id',
    'subjectId must be a user id',
    (value) =>
      value === undefined ||
      (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) ||
      (typeof value === 'string' && /^\d+$/.test(value))
  );

/** A field that belongs to another method: refused, so a body never carries a proof it does not
 * use. */
const absent = <T extends yup.BaseSchema>(schema: T) =>
  schema.test(
    'absent',
    // yup's own message template, not a JavaScript one
    // eslint-disable-next-line no-template-curly-in-string
    '${path} does not belong to this method',
    (value: unknown) => value === undefined
  );

/**
 * `POST /mfa/reauth`. Each method carries only its own proof; which methods the account may use is
 * the service's decision. `assertion` is left to `@simplewebauthn/server`, as at login.
 */
const reauthSchema = yup
  .object()
  .shape({
    action: yup
      .string()
      .oneOf([...STEP_UP_ACTIONS])
      .required(),
    subjectId: subjectIdSchema,
    method: yup
      .string()
      .oneOf(['totp', 'recovery', 'password', 'passkey', 'recent-login'])
      .required(),
    code: yup
      .string()
      .min(6)
      .max(32)
      .when('method', {
        is: (method: string) => method === 'totp' || method === 'recovery',
        then: (schema) => schema.required(),
        otherwise: absent,
      }),
    password: yup.string().when('method', {
      is: 'password',
      then: (schema) => schema.required(),
      otherwise: absent,
    }),
    challengeToken: yup
      .string()
      .max(64)
      .when('method', {
        is: 'passkey',
        then: (schema) => schema.required(),
        otherwise: absent,
      }),
    assertion: yup.object().when('method', {
      is: 'passkey',
      then: (schema) => schema.required(),
      otherwise: absent,
    }),
  })
  .required()
  .noUnknown();

/** `name` is bounded 1..50 *after* trimming, hence a `test` rather than `.max(50)`; the `.max(200)`
 * only stops the test running over something absurd. `registration` is left to the library, as
 * `assertion` is above. */
const registerPasskeySchema = yup
  .object()
  .shape({
    name: yup
      .string()
      .required()
      .max(200)
      .test('trimmed-length', 'name must be 1 to 50 characters', (value) => {
        const trimmed = (value ?? '').trim();
        return trimmed.length >= 1 && trimmed.length <= 50;
      }),
    registration: yup.object().required(),
  })
  .required()
  .noUnknown();

/** Passkey removal: the id in the body, as the route has always taken it. */
const removePasskeySchema = yup
  .object()
  .shape({
    id: yup.string().matches(/^\d+$/).required(),
  })
  .required()
  .noUnknown();

const noticesSeenSchema = yup
  .object()
  .shape({ ids: yup.array().of(yup.number().integer().required()).optional() })
  .required()
  .noUnknown();

export const validateEmptyBody = validateYupSchema(emptySchema);
export const validateMfaCodeInput = validateYupSchema(codeOnlySchema);
export const validateMfaNoticesSeenInput = validateYupSchema(noticesSeenSchema);
export const validateReauthInput = validateYupSchema(reauthSchema);
export const validateRemovePasskeyInput = validateYupSchema(removePasskeySchema);
export const validateRegisterPasskeyInput = validateYupSchema(registerPasskeySchema);
