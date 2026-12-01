/**
 * Whether a form error key belongs to an input: an error on the input itself, or on a nested key
 * of it, as a plugin input that holds an object (`pluginOptions.spaces`) gets errors at
 * `pluginOptions.spaces.availableIn`.
 */
const isErrorOfInput = (key: string, inputName: string) =>
  key === inputName || key.startsWith(`${inputName}.`);

/**
 * Whether one of the form errors belongs to these inputs.
 */
export const hasErrorForInputs = (formErrors: Record<string, unknown>, inputNames: string[]) =>
  Object.keys(formErrors).some((key) => inputNames.some((name) => isErrorOfInput(key, name)));

/**
 * The form errors without the ones of this input, so changing the input clears them all.
 */
export const omitErrorsForInput = <TErrors extends Record<string, unknown>>(
  formErrors: TErrors,
  inputName: string
): TErrors =>
  Object.fromEntries(
    Object.entries(formErrors).filter(([key]) => !isErrorOfInput(key, inputName))
  ) as TErrors;
