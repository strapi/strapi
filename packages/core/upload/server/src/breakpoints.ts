import type { Core } from '@strapi/types';

import type { Breakpoint, BreakpointFormat, Config } from './types';

/**
 * Output formats a breakpoint can convert to, with the extension and MIME type of the
 * generated file.
 */
export const BREAKPOINT_FORMATS = {
  webp: { ext: '.webp', mime: 'image/webp' },
  avif: { ext: '.avif', mime: 'image/avif' },
  jpeg: { ext: '.jpeg', mime: 'image/jpeg' },
  png: { ext: '.png', mime: 'image/png' },
} as const satisfies Record<BreakpointFormat, { ext: string; mime: string }>;

const isBreakpointFormat = (format: unknown): format is BreakpointFormat =>
  typeof format === 'string' && Object.hasOwn(BREAKPOINT_FORMATS, format);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Explains why a `{ breakpoint, format }` entry cannot be used, or returns `undefined` when it can.
 * Plain values (the `{ large: 1000 }` form) are never rejected, so existing configs keep working.
 */
const getBreakpointError = (value: unknown) => {
  if (!isPlainObject(value)) {
    return undefined;
  }

  if (typeof value.breakpoint !== 'number') {
    return `"breakpoint" must be a number (got ${JSON.stringify(value.breakpoint)})`;
  }

  if (!isBreakpointFormat(value.format)) {
    const formats = Object.keys(BREAKPOINT_FORMATS).join(', ');
    return `"format" must be one of ${formats} (got ${JSON.stringify(value.format)})`;
  }

  return undefined;
};

/**
 * Reads a `breakpoints` entry in either form: a size (`1000`) keeps the format of the uploaded
 * image, `{ breakpoint: 1000, format: 'webp' }` converts it.
 * Returns `null` for an entry that cannot be used: `warnOnInvalidBreakpoints` reports those at startup.
 */
export const resolveBreakpoint = (
  value: Breakpoint
): { breakpoint: number; format: BreakpointFormat | null } | null => {
  if (!isPlainObject(value)) {
    return { breakpoint: value, format: null };
  }

  if (getBreakpointError(value)) {
    return null;
  }

  return { breakpoint: value.breakpoint, format: value.format };
};

/**
 * An unusable `{ breakpoint, format }` entry is skipped on upload, so its format would be missing
 * from every file with nothing to say why.
 */
export const warnOnInvalidBreakpoints = ({ strapi }: { strapi: Core.Strapi }) => {
  const breakpoints = strapi.config.get<Partial<Config> | undefined>('plugin::upload')?.breakpoints;

  if (!isPlainObject(breakpoints)) {
    return;
  }

  for (const [key, value] of Object.entries(breakpoints)) {
    const error = getBreakpointError(value);

    if (error) {
      strapi.log.warn(
        `upload.config.breakpoints.${key} is ignored: ${error}. No "${key}" format will be generated.`
      );
    }
  }
};
