import admin from '../index';
import { addItemBadge } from '../pages/Assets/components/ItemBadges';

jest.mock('cropperjs/dist/cropper.css?raw', () => '', {
  virtual: true,
});

describe('upload admin register', () => {
  it('exposes the item badge api on the plugin', () => {
    const registerPlugin = jest.fn();
    const app = {
      addComponents: jest.fn(),
      addFields: jest.fn(),
      addMenuLink: jest.fn(),
      addReducers: jest.fn(),
      addSettingsLink: jest.fn(),
      createHook: jest.fn(),
      registerPlugin,
    };

    // `AdminInput` types `register` as unknown, and the stub has only the methods it calls
    const register = admin.register as (stub: typeof app) => void;
    register(app);

    expect(registerPlugin).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'upload', apis: { unstable_addItemBadge: addItemBadge } })
    );
  });
});
