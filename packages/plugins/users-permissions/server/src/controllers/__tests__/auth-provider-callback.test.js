'use strict';

/* eslint-env jest */

const createContext = require('../../../../../../../tests/helpers/create-context');

const NO_SESSION = 'OAuth authentication requires a completed provider session';

const createAuthController = () => require('../auth')({ strapi: global.strapi });

describe('Auth controller - provider callback', () => {
  let controller;
  let services;

  const createProviderContext = ({ provider = 'github', grant } = {}) =>
    createContext(
      { params: { provider } },
      {
        params: { provider },
        send: jest.fn(),
        state: {},
        session: grant === undefined ? {} : { grant },
      }
    );

  const freshGrant = (overrides = {}) => ({
    provider: 'github',
    issuedAt: Date.now(),
    response: { access_token: 'provider-token' },
    ...overrides,
  });

  beforeEach(() => {
    services = {
      providers: { connect: jest.fn(async () => ({ id: 1, blocked: false })) },
      jwt: { issue: jest.fn(() => 'issued-jwt') },
    };

    global.strapi = {
      config: { get: jest.fn((path, defaultValue) => defaultValue) },
      store: jest.fn(() => ({ get: jest.fn(async () => ({ github: { enabled: true } })) })),
      plugins: { 'users-permissions': { services } },
      getModel: jest.fn(() => ({})),
      contentAPI: { sanitize: { output: jest.fn(async (user) => user) } },
    };

    controller = createAuthController();
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('signs the user in with the provider session', async () => {
    const ctx = createProviderContext({ grant: freshGrant() });

    await controller.callback(ctx);

    expect(services.providers.connect).toHaveBeenCalledWith(
      'github',
      { access_token: 'provider-token' },
      { grantResponse: { access_token: 'provider-token' } }
    );
    expect(ctx.send).toHaveBeenCalledWith({ jwt: 'issued-jwt', user: { id: 1, blocked: false } });
  });

  test('clears the provider session once it is used', async () => {
    const ctx = createProviderContext({ grant: freshGrant() });

    await controller.callback(ctx);

    expect(ctx.session.grant).toEqual({});
  });

  test('refuses a second sign-in with the same session', async () => {
    const ctx = createProviderContext({ grant: freshGrant() });

    await controller.callback(ctx);
    await expect(controller.callback(ctx)).rejects.toThrow(NO_SESSION);

    expect(services.providers.connect).toHaveBeenCalledTimes(1);
  });

  test('refuses a provider session from another provider', async () => {
    const ctx = createProviderContext({ grant: freshGrant({ provider: 'google' }) });

    await expect(controller.callback(ctx)).rejects.toThrow(NO_SESSION);

    expect(services.providers.connect).not.toHaveBeenCalled();
    expect(ctx.session.grant).toEqual({});
  });

  test('refuses a provider session older than five minutes', async () => {
    const ctx = createProviderContext({
      grant: freshGrant({ issuedAt: Date.now() - 5 * 60 * 1000 - 1 }),
    });

    await expect(controller.callback(ctx)).rejects.toThrow(NO_SESSION);

    expect(services.providers.connect).not.toHaveBeenCalled();
    expect(ctx.session.grant).toEqual({});
  });

  test('refuses a provider session without an issue time', async () => {
    const ctx = createProviderContext({ grant: freshGrant({ issuedAt: undefined }) });

    await expect(controller.callback(ctx)).rejects.toThrow(NO_SESSION);

    expect(services.providers.connect).not.toHaveBeenCalled();
  });

  test('clears the provider session when the sign-in fails', async () => {
    services.providers.connect.mockRejectedValue(new Error('Email is already taken.'));
    const ctx = createProviderContext({ grant: freshGrant() });

    await expect(controller.callback(ctx)).rejects.toThrow('Email is already taken.');

    expect(ctx.session.grant).toEqual({});
  });

  test('refuses a callback without a provider session', async () => {
    const ctx = createProviderContext();

    await expect(controller.callback(ctx)).rejects.toThrow(NO_SESSION);

    expect(services.providers.connect).not.toHaveBeenCalled();
  });
});
