import set from 'lodash/set';

interface ApiError {
  message?: string;
  details?: { errors?: Array<{ path?: unknown; message?: unknown }> };
}

/**
 * Splits the server errors at `plugins.<pluginId>` of a form with plugin fields. `onFields` holds
 * the errors of plugins that have a field, by plugin id. A plugin can refuse a save without a field
 * in the form: `otherMessage` then holds its message, for the form to show elsewhere. `undefined`
 * when no error is a plugin's.
 */
const splitPluginErrors = (error: unknown, hasField: (pluginId: string) => boolean) => {
  const apiError = error as ApiError | undefined;
  const onFields: Record<string, unknown> = {};
  let otherMessage: string | undefined;
  let found = false;

  for (const { path, message } of apiError?.details?.errors ?? []) {
    if (Array.isArray(path) && path[0] === 'plugins' && typeof path[1] === 'string') {
      const [, pluginId, ...fieldPath] = path.map(String);
      found = true;

      if (!hasField(pluginId)) {
        otherMessage ??= typeof message === 'string' ? message : apiError?.message;
      } else if (fieldPath.length === 0) {
        onFields[pluginId] = message;
      } else {
        set(onFields, [pluginId, ...fieldPath], message);
      }
    }
  }

  if (!found) {
    return undefined;
  }

  return { onFields: Object.keys(onFields).length > 0 ? onFields : undefined, otherMessage };
};

export { splitPluginErrors };
export type { ApiError };
