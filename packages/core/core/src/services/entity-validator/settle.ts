/**
 * yup 0.32 settles a validation only when every test and every lazy builder returns. Two kinds of
 * error leave it pending forever, with an unhandled rejection:
 * - an async test that rejects,
 * - a lazy builder that throws while yup validates a nested value, after an async test ran.
 *
 * The helpers below catch such an error, record it in the validation context and fail the value,
 * so the validation settles. Once yup is done, `throwUnexpectedError` rethrows the recorded error:
 * it is not a validation error, so the request fails with a 500 and the error is logged.
 */
import { yup } from '@strapi/utils';

const UNEXPECTED_ERRORS = Symbol('unexpectedErrors');

export type SettleContext = { [UNEXPECTED_ERRORS]: unknown[] };

type MaybeContext = { context?: Partial<SettleContext> } | undefined;

/**
 * Creates the yup `context` of one validation. Pass it to `validate` in the `context` option.
 */
export const createSettleContext = (): SettleContext => ({ [UNEXPECTED_ERRORS]: [] });

const recordUnexpectedError = (options: MaybeContext, error: unknown) => {
  options?.context?.[UNEXPECTED_ERRORS]?.push(error);
};

/**
 * Throws the first error recorded during the validation that used `context`, if any.
 */
export const throwUnexpectedError = (context: SettleContext) => {
  const [error] = context[UNEXPECTED_ERRORS];

  if (error !== undefined) {
    // The original error is rethrown as is, whatever its type.
    // eslint-disable-next-line @typescript-eslint/no-throw-literal
    throw error;
  }
};

const unexpectedErrorSchema = () =>
  yup.mixed().test('unexpected-error', 'Unable to validate this value', () => false);

/**
 * A `yup.lazy` whose builder never throws: an error fails the value instead.
 */
export const safeLazy = (builder: (value: any, options: MaybeContext) => yup.AnySchema) =>
  yup.lazy((value, options) => {
    try {
      return builder(value, options);
    } catch (error) {
      recordUnexpectedError(options, error);
      return unexpectedErrorSchema();
    }
  });

/**
 * Wraps an async yup test so that it never rejects: an error fails the value instead.
 */
export const safeAsyncTest = <TValue>(
  test: (this: yup.TestContext, value: TValue) => Promise<boolean | yup.ValidationError>
) =>
  async function safeTest(this: yup.TestContext, value: TValue) {
    try {
      return await test.call(this, value);
    } catch (error) {
      recordUnexpectedError(this.options as MaybeContext, error);
      return this.createError({ message: 'Unable to validate this value' });
    }
  };
