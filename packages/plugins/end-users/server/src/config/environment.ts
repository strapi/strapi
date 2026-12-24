/**
 * Whether the plugin runs in development. Strapi treats an unset or empty `NODE_ENV` as
 * development, and so does every check here that depends on it: the secret the plugin generates
 * (`register.ts`) and the validator that refuses a missing one elsewhere (`validate-config.ts`) must
 * agree, or a start could pass the validator with no secret at all.
 */
export const isDevelopment = (envVars: Record<string, string | undefined> = process.env) =>
  (envVars.NODE_ENV || 'development') === 'development';
