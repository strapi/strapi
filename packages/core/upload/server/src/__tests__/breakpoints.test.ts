import type { Core } from '@strapi/types';

import { resolveBreakpoint, warnOnInvalidBreakpoints } from '../breakpoints';

const createStrapi = (breakpoints?: unknown) =>
  ({
    config: {
      get: jest.fn((path: string) => (path === 'plugin::upload' ? { breakpoints } : undefined)),
    },
    log: { warn: jest.fn() },
  }) as unknown as Core.Strapi & { log: { warn: jest.Mock } };

describe('Upload breakpoints', () => {
  describe('resolveBreakpoint', () => {
    test('reads a plain size as a breakpoint that keeps the original format', () => {
      expect(resolveBreakpoint(1000)).toEqual({ breakpoint: 1000, format: null });
    });

    test.each(['webp', 'avif', 'jpeg', 'png'] as const)('reads a %s breakpoint', (format) => {
      expect(resolveBreakpoint({ breakpoint: 750, format })).toEqual({ breakpoint: 750, format });
    });

    test.each([
      [
        'a format sharp supports but that is not a web output format',
        { breakpoint: 750, format: 'tiff' },
      ],
      ['an alias of a supported format', { breakpoint: 750, format: 'jpg' }],
      ['an inherited property name', { breakpoint: 750, format: 'toString' }],
      ['an unknown format', { breakpoint: 750, format: 'notwebp' }],
      ['a missing format', { breakpoint: 750 }],
      ['a missing breakpoint', { format: 'webp' }],
      ['a breakpoint that is not a number', { breakpoint: '750', format: 'webp' }],
    ])('rejects %s', (_, value) => {
      expect(resolveBreakpoint(value as never)).toBeNull();
    });
  });

  describe('warnOnInvalidBreakpoints', () => {
    test('stays quiet when breakpoints are not configured', () => {
      const strapi = createStrapi();

      warnOnInvalidBreakpoints({ strapi });

      expect(strapi.log.warn).not.toHaveBeenCalled();
    });

    test('stays quiet for valid breakpoints in both forms', () => {
      const strapi = createStrapi({
        large: 1000,
        large_webp: { breakpoint: 1000, format: 'webp' },
        medium_avif: { breakpoint: 750, format: 'avif' },
      });

      warnOnInvalidBreakpoints({ strapi });

      expect(strapi.log.warn).not.toHaveBeenCalled();
    });

    test('warns once for each breakpoint that will be ignored', () => {
      const strapi = createStrapi({
        large: 1000,
        large_tiff: { breakpoint: 1000, format: 'tiff' },
        medium_webp: { breakpoint: '750', format: 'webp' },
      });

      warnOnInvalidBreakpoints({ strapi });

      expect(strapi.log.warn.mock.calls).toEqual([
        [
          'upload.config.breakpoints.large_tiff is ignored: "format" must be one of webp, avif, jpeg, png (got "tiff"). No "large_tiff" format will be generated.',
        ],
        [
          'upload.config.breakpoints.medium_webp is ignored: "breakpoint" must be a number (got "750"). No "medium_webp" format will be generated.',
        ],
      ]);
    });
  });
});
