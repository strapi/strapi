import register from '../register';
import customOrder from '../custom-order';

jest.mock('../custom-order', () => ({
  __esModule: true,
  default: { register: jest.fn() },
}));

describe('content-manager register', () => {
  it('registers the configuration rename handler', async () => {
    const registerAttributeRenameHandler = jest.fn();
    const strapi = { db: { schema: { registerAttributeRenameHandler } } };

    await register({ strapi } as never);

    expect(registerAttributeRenameHandler).toHaveBeenCalledTimes(1);
    expect(typeof registerAttributeRenameHandler.mock.calls[0][0]).toBe('function');
    expect(customOrder.register).toHaveBeenCalledWith({ strapi });
  });
});
