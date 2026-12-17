import { describe, it, expect, vi, beforeEach } from 'vitest';

const koaCors = vi.hoisted(() => vi.fn(() => 'middleware'));
vi.mock('@koa/cors', () => ({ default: koaCors }));

// eslint-disable-next-line import/first
import { cors } from '../cors';

describe('CORS middleware allowed headers', () => {
  beforeEach(() => {
    koaCors.mockClear();
  });

  it('allows the admin step-up header by default', () => {
    cors({ origin: '*' }, { strapi: {} as never });

    expect(koaCors).toHaveBeenCalledWith(
      expect.objectContaining({
        allowHeaders: ['Content-Type', 'Authorization', 'Origin', 'Accept', 'X-Strapi-Reauth'],
      })
    );
  });

  it('uses a configured list as it is', () => {
    cors({ origin: '*', headers: ['Content-Type'] }, { strapi: {} as never });

    expect(koaCors).toHaveBeenCalledWith(
      expect.objectContaining({ allowHeaders: ['Content-Type'] })
    );
  });
});
