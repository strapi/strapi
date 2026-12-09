import { createStrapi } from '@strapi/core';

import { action } from '../ts/generate-types';

const mockGenerate = jest.fn();

jest.mock('@strapi/typescript-utils', () => ({
  // No dist dir: the dist dir cleanup is skipped (it is tested in generate-types-clean-dist.test.ts)
  resolveOutDir: jest.fn().mockResolvedValue(undefined),
  generators: { generate: (...args: unknown[]) => mockGenerate(...args) },
}));

jest.mock('@strapi/core', () => ({
  compileStrapi: jest.fn(async () => ({ appDir: '/app' })),
  createStrapi: jest.fn(),
}));

describe('ts:generate-types', () => {
  // `config.get` returns undefined: typescript.strictTypes is off
  let app: { destroy: jest.Mock; config: { get: () => undefined } };

  beforeEach(() => {
    mockGenerate.mockReset();
    app = { destroy: jest.fn(), config: { get: () => undefined } };
    jest.mocked(createStrapi).mockReturnValue({ register: jest.fn(async () => app) } as never);
  });

  afterEach(() => {
    process.exitCode = undefined;
  });

  test('exits with 0 when the types are generated', async () => {
    mockGenerate.mockResolvedValue({});

    await action({});

    expect(mockGenerate).toHaveBeenCalledWith(
      expect.objectContaining({ strapi: app, pwd: '/app' })
    );
    expect(app.destroy).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBeUndefined();
  });

  test('stops the app and sets the exit code to 1 when a generator fails', async () => {
    mockGenerate.mockRejectedValue(new Error('Failed to generate types for contentTypes: boom'));

    await action({});

    expect(app.destroy).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(1);
  });
});
