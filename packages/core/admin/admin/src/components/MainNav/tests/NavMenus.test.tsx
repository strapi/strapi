import * as React from 'react';

import { lightTheme } from '@strapi/design-system';
import { Earth } from '@strapi/icons';
import { act, render, screen } from '@tests/utils';

import { MainNav, type MainNavMenuArgs } from '../../../core/apis/MainNav';
import { MainNavMenu, NavMenus, type MainNavMenuProps } from '../NavMenus';

jest.mock('../../../hooks/useMediaQuery', () => ({
  useIsDesktop: jest.fn(() => true),
}));

const onSelect = jest.fn();

const CONTROL_CENTER = { label: 'Control center', icon: <span>CC</span> };

const renderMenu = (
  props: Partial<Omit<MainNavMenuProps, 'showLabel'>> = {},
  { showLabel = false, permissions }: { showLabel?: boolean; permissions?: never[] } = {}
) => {
  const mainNav = new MainNav();
  mainNav.addMenu({
    id: 'spaces',
    permissions,
    Component: ({ showLabel }) => (
      <MainNavMenu label="Space" current={CONTROL_CENTER} showLabel={showLabel} {...props}>
        <MainNavMenu.Label>Spaces</MainNavMenu.Label>
        <MainNavMenu.Item onSelect={() => onSelect('control-center')}>
          Control center
        </MainNavMenu.Item>
        <MainNavMenu.Separator />
        <MainNavMenu.Item onSelect={() => onSelect('france')}>France</MainNavMenu.Item>
      </MainNavMenu>
    ),
  });

  return render(<NavMenus showLabel={showLabel} />, { providerOptions: { mainNav } });
};

describe('NavMenus', () => {
  beforeEach(() => {
    onSelect.mockClear();
  });

  it('hides the menu without a current value', () => {
    renderMenu({ current: null });

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText(/Space/)).not.toBeInTheDocument();
  });

  it('shows a placeholder while the current value loads, then the menu', async () => {
    let current: MainNavMenuProps['current'] = null;
    const listeners = new Set<() => void>();
    const subscribe = (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    const mainNav = new MainNav();
    mainNav.addMenu({
      id: 'spaces',
      Component: ({ showLabel }) => {
        const value = React.useSyncExternalStore(subscribe, () => current);

        return <MainNavMenu label="Space" current={value} loading={!value} showLabel={showLabel} />;
      },
    });

    render(<NavMenus />, { providerOptions: { mainNav } });

    expect(await screen.findByText('Space: loading')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();

    act(() => {
      current = { label: 'France', icon: <span>FR</span> };
      listeners.forEach((listener) => listener());
    });

    expect(await screen.findByRole('button', { name: 'Space: France' })).toBeInTheDocument();
    expect(screen.queryByText('Space: loading')).not.toBeInTheDocument();
  });

  it('shows the menu name next to the placeholder in the mobile menu', async () => {
    renderMenu({ current: null, loading: true }, { showLabel: true });

    expect(await screen.findByText('Space')).toBeVisible();
  });

  it('shows the placeholder while loading, even with a current value', async () => {
    renderMenu({ loading: true });

    expect(await screen.findByText('Space: loading')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('keeps a plugin menu to the size of the trigger, and takes no space without one', async () => {
    const mainNav = new MainNav();
    mainNav.addMenu({
      id: 'large',
      Component: () => <div style={{ height: 400 }}>Large</div>,
    });
    mainNav.addMenu({ id: 'hidden', Component: () => null });

    render(<NavMenus />, { providerOptions: { mainNav } });

    // Jest does not compile Tailwind, so this checks the classes, and the browser the box
    const box = (await screen.findByText('Large')).parentElement!;
    expect(box).toHaveClass('size-12', 'overflow-hidden', 'empty:hidden');

    // The next box holds the menu that renders nothing
    expect(box.nextElementSibling).toHaveClass('empty:hidden');
    expect(box.nextElementSibling).toBeEmptyDOMElement();
  });

  it('shows a read-only value without a menu', async () => {
    renderMenu({ current: { label: 'Pebble & Pine', icon: <span>PP</span> }, readOnly: true });

    expect(await screen.findByText('Space: Pebble & Pine')).toBeInTheDocument();
    expect(screen.getByText('PP')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('rings the current value while the menu is open', async () => {
    const { user } = renderMenu();

    const trigger = await screen.findByRole('button', { name: 'Space: Control center' });
    const icon = screen.getByText('CC').parentElement!;

    // Jest does not compile Tailwind, so this checks the classes, and the browser the outline
    expect(trigger).toHaveClass('group/nav-menu');
    expect(icon).toHaveClass(
      'rounded-full',
      'group-data-[state=open]/nav-menu:outline-2',
      'group-data-[state=open]/nav-menu:outline-offset-2'
    );
    // Not the design system default, so an app's custom theme colours the ring
    expect(icon).toHaveStyle({ outlineColor: lightTheme.colors.primary600 });
    expect(trigger).toHaveAttribute('data-state', 'closed');

    await user.click(trigger);

    expect(trigger).toHaveAttribute('data-state', 'open');
  });

  it('shows the current value in the trigger and its accessible name', async () => {
    renderMenu();

    const trigger = await screen.findByRole('button', { name: 'Space: Control center' });

    expect(trigger).toHaveTextContent('CC');
  });

  it('shows the name in a tooltip, and next to the icon in the mobile menu', async () => {
    const { user, unmount } = renderMenu();

    await user.hover(await screen.findByRole('button', { name: 'Space: Control center' }));
    expect((await screen.findAllByRole('tooltip'))[0]).toHaveTextContent('Space: Control center');

    unmount();

    const { user: mobileUser } = renderMenu({}, { showLabel: true });

    const trigger = await screen.findByRole('button', { name: 'Space: Control center' });
    // Visible, not only for screen readers, and on one line: the box around the menu clips a second
    const label = screen.getByText('Space: Control center');
    expect(label).toBeVisible();
    expect(getComputedStyle(label).whiteSpace).toBe('nowrap');

    await mobileUser.hover(trigger);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('opens the plugin items and closes once one is selected', async () => {
    const { user } = renderMenu();

    await user.click(await screen.findByRole('button', { name: 'Space: Control center' }));
    expect(screen.getByText('Spaces')).toBeInTheDocument();
    expect(screen.getByRole('separator')).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'France' }));

    expect(onSelect).toHaveBeenCalledWith('france');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('closes on Escape', async () => {
    const { user } = renderMenu();

    await user.click(await screen.findByRole('button', { name: 'Space: Control center' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();

    await user.keyboard('[Escape]');

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('hides a menu from users without its permissions, without rendering its component', async () => {
    const NotHeld = jest.fn(() => null);
    const mainNav = new MainNav();
    const spaces: MainNavMenuArgs = {
      id: 'held',
      permissions: [{ action: 'admin::users.read', subject: null } as never],
      Component: ({ showLabel }) => (
        <MainNavMenu
          label="Space"
          current={{ label: 'Control center', icon: <Earth /> }}
          showLabel={showLabel}
        />
      ),
    };
    mainNav.addMenu(spaces);
    mainNav.addMenu({
      id: 'not-held',
      permissions: [{ action: 'plugin::spaces.read', subject: null } as never],
      Component: NotHeld,
    });

    render(<NavMenus />, { providerOptions: { mainNav } });

    expect(
      await screen.findByRole('button', { name: 'Space: Control center' })
    ).toBeInTheDocument();
    // Nor while the permissions were loading
    expect(NotHeld).not.toHaveBeenCalled();
  });
});
