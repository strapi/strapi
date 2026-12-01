import { Earth } from '@strapi/icons';
import { render, screen } from '@tests/utils';

import { MainNav } from '../../../core/apis/MainNav';
import { NavBurgerMenu } from '../NavBurgerMenu';
import { MainNavMenu } from '../NavMenus';

describe('NavBurgerMenu', () => {
  it('shows plugin menus with their name, right before the profile menu', async () => {
    const mainNav = new MainNav();
    mainNav.addMenu({
      id: 'spaces',
      Component: ({ showLabel }) => (
        <MainNavMenu
          label="Space"
          current={{ label: 'Control center', icon: <Earth /> }}
          showLabel={showLabel}
        >
          <MainNavMenu.Item>France</MainNavMenu.Item>
        </MainNavMenu>
      ),
    });

    render(
      <NavBurgerMenu isShown listLinks={[]} handleClickOnLink={jest.fn()} onClose={jest.fn()} />,
      { providerOptions: { mainNav } }
    );

    const spaces = await screen.findByRole('button', { name: 'Space: Control center' });
    const menuTriggers = screen
      .getAllByRole('button')
      .filter((button) => button.getAttribute('aria-haspopup') === 'menu');

    expect(menuTriggers).toHaveLength(2);
    expect(menuTriggers[0]).toBe(spaces);
  });

  it('closes once an item of a plugin menu is selected, even without navigating', async () => {
    const onClose = jest.fn();
    const mainNav = new MainNav();
    mainNav.addMenu({
      id: 'spaces',
      Component: ({ showLabel }) => (
        <MainNavMenu
          label="Space"
          current={{ label: 'Control center', icon: <Earth /> }}
          showLabel={showLabel}
        >
          <MainNavMenu.Item>France</MainNavMenu.Item>
        </MainNavMenu>
      ),
    });

    const { user } = render(
      <NavBurgerMenu isShown listLinks={[]} handleClickOnLink={jest.fn()} onClose={onClose} />,
      { providerOptions: { mainNav } }
    );

    await user.click(await screen.findByRole('button', { name: 'Space: Control center' }));
    await user.click(screen.getByRole('menuitem', { name: 'France' }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
