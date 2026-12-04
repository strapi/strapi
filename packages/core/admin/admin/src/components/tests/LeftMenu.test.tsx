import { Earth, House } from '@strapi/icons';
import { render as renderRTL, screen } from '@tests/utils';

import { MainNav } from '../../core/apis/MainNav';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import { LeftMenu } from '../LeftMenu';
import { MainNavMenu } from '../MainNav/NavMenus';

jest.mock('../../features/Tracking', () => ({
  useTracking: jest.fn(() => ({ trackUsage: jest.fn() })),
}));

jest.mock('../../hooks/useMediaQuery', () => ({
  useIsDesktop: jest.fn(() => true),
}));

describe('LeftMenu', () => {
  it('does not crash when plugin section links are missing during menu initialization', () => {
    renderRTL(
      <LeftMenu
        generalSectionLinks={[
          {
            to: '/content-manager',
            icon: House,
            intlLabel: {
              id: 'content-manager.plugin.name',
              defaultMessage: 'Content Manager',
            },
            permissions: [],
          },
        ]}
        // @ts-expect-error - reproduces incomplete menu state from plugin registration.
        pluginsSectionLinks={undefined}
        topMobileNavigation={[]}
        burgerMobileNavigation={[]}
      />
    );

    expect(screen.getByRole('link', { name: 'Content Manager' })).toBeInTheDocument();
  });

  it('gives the burger button no background of its own, so a tint shows through', () => {
    renderRTL(
      <LeftMenu
        generalSectionLinks={[]}
        pluginsSectionLinks={[]}
        topMobileNavigation={[]}
        burgerMobileNavigation={[]}
      />
    );

    const burger = screen.getByRole('button', { name: 'Menu', hidden: true });

    expect(getComputedStyle(burger).backgroundColor).toBe('transparent');
  });

  it('renders plugin menus at the bottom, right before the profile menu', async () => {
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

    renderRTL(
      <LeftMenu
        generalSectionLinks={[]}
        pluginsSectionLinks={[]}
        topMobileNavigation={[]}
        burgerMobileNavigation={[]}
      />,
      { providerOptions: { mainNav } }
    );

    // The bottom of the desktop navigation is hidden below the large breakpoint, as in jsdom
    const spaces = await screen.findByRole('button', {
      name: 'Space: Control center',
      hidden: true,
    });
    const buttons = screen.getAllByRole('button', { hidden: true });

    const profile = buttons[buttons.indexOf(spaces) + 1];

    // Next comes the profile menu trigger, with no name here as no user is logged in
    expect(profile).toHaveAttribute('aria-haspopup', 'menu');
    expect(profile).toHaveTextContent('');
  });

  it('renders plugin menus once on mobile, in the burger menu only', async () => {
    jest.mocked(useIsDesktop).mockReturnValue(false);
    const Spaces = jest.fn(() => null);
    const mainNav = new MainNav();
    mainNav.addMenu({ id: 'spaces', Component: Spaces });

    try {
      renderRTL(
        <LeftMenu
          generalSectionLinks={[]}
          pluginsSectionLinks={[]}
          topMobileNavigation={[]}
          burgerMobileNavigation={[]}
        />,
        { providerOptions: { mainNav } }
      );

      // The burger menu is closed, and the desktop section is hidden with CSS
      expect(await screen.findByRole('button', { name: 'Menu', hidden: true })).toBeInTheDocument();
      expect(Spaces).not.toHaveBeenCalled();
    } finally {
      jest.mocked(useIsDesktop).mockReturnValue(true);
    }
  });

  it('closes the burger menu once the screen reaches desktop', async () => {
    jest.mocked(useIsDesktop).mockReturnValue(false);
    const props = {
      generalSectionLinks: [],
      pluginsSectionLinks: [],
      topMobileNavigation: [],
      burgerMobileNavigation: [],
    };

    try {
      const { user, rerender } = renderRTL(<LeftMenu {...props} />);
      const burger = screen.getByRole('button', { name: 'Menu', hidden: true });

      await user.click(burger);
      expect(burger).toHaveAttribute('aria-expanded', 'true');

      // A resize past the large breakpoint, or a tablet rotation
      jest.mocked(useIsDesktop).mockReturnValue(true);
      rerender(<LeftMenu {...props} />);

      expect(burger).toHaveAttribute('aria-expanded', 'false');
    } finally {
      jest.mocked(useIsDesktop).mockReturnValue(true);
    }
  });
});
