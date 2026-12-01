/**
 * Whether one of the form errors belongs to these inputs: an error on the input itself, or on a
 * nested key of it, as a plugin input that holds an object (`pluginOptions.spaces`) gets errors
 * at `pluginOptions.spaces.availableIn`.
 */
export const hasErrorForInputs = (formErrors: Record<string, unknown>, inputNames: string[]) =>
  Object.keys(formErrors).some((key) =>
    inputNames.some((name) => key === name || key.startsWith(`${name}.`))
  );
