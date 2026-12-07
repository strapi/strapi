import * as React from 'react';

import { lightTheme } from '@strapi/design-system';
import { act, fireEvent, render, screen } from '@tests/utils';

import { MainNav } from '../../../core/apis/MainNav';
import { MainNavMenu, NavMenus, type MainNavMenuProps } from '../NavMenus';

jest.mock('../../../hooks/useMediaQuery', () => ({
  useIsDesktop: jest.fn(() => true),
}));

const onSelect = jest.fn();

const CONTROL_CENTER = { label: 'Control center', icon: <span>CC</span> };

const renderMenu = (
  props: Partial<Omit<MainNavMenuProps, 'showLabel'>> = {},
  { showLabel = false, onItemSelect }: { showLabel?: boolean; onItemSelect?: () => void } = {}
) => {
  const mainNav = new MainNav();
  mainNav.addMenu({
    id: 'spaces',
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

  return render(<NavMenus showLabel={showLabel} onItemSelect={onItemSelect} />, {
    providerOptions: { mainNav },
  });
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
    // Centred, as a read-only value or the placeholder is shorter than the trigger
    expect(box).toHaveClass('flex', 'items-center', 'justify-center');

    // The next box holds the menu that renders nothing
    expect(box.nextElementSibling).toHaveClass('empty:hidden');
    expect(box.nextElementSibling).toBeEmptyDOMElement();
  });

  it('hides a plugin menu that fails to render, and keeps the others', async () => {
    // React and the boundary both report the error
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    const mainNav = new MainNav();
    mainNav.addMenu({
      id: 'broken',
      Component: () => {
        throw new Error('Broken menu');
      },
    });
    mainNav.addMenu({
      id: 'spaces',
      Component: ({ showLabel }) => (
        <MainNavMenu label="Space" current={CONTROL_CENTER} showLabel={showLabel} />
      ),
    });

    try {
      render(<NavMenus />, { providerOptions: { mainNav } });

      expect(
        await screen.findByRole('button', { name: 'Space: Control center' })
      ).toBeInTheDocument();
      expect(consoleError).toHaveBeenCalledWith(
        'The main navigation menu "broken" failed to render and is hidden.',
        expect.objectContaining({ message: 'Broken menu' })
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it('lets a plugin menu that suspends wait on its own, and keeps the others', async () => {
    const mainNav = new MainNav();
    mainNav.addMenu({
      id: 'lazy',
      // Never resolves, like a lazy component still loading
      Component: React.lazy(() => new Promise<never>(() => {})),
    });
    mainNav.addMenu({
      id: 'spaces',
      Component: ({ showLabel }) => (
        <MainNavMenu label="Space" current={CONTROL_CENTER} showLabel={showLabel} />
      ),
    });

    render(<NavMenus />, { providerOptions: { mainNav } });

    expect(
      await screen.findByRole('button', { name: 'Space: Control center' })
    ).toBeInTheDocument();
  });

  it('shows a read-only value without a menu', async () => {
    renderMenu({ current: { label: 'Pebble & Pine', icon: <span>PP</span> }, readOnly: true });

    expect(await screen.findByText('Space: Pebble & Pine')).toBeInTheDocument();
    expect(screen.getByText('PP')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows the tooltip of a read-only value to keyboard users', async () => {
    const { user } = renderMenu({
      current: { label: 'Pebble & Pine', icon: <span>PP</span> },
      readOnly: true,
    });

    await screen.findByText('PP');
    await user.tab();

    expect((await screen.findAllByRole('tooltip'))[0]).toHaveTextContent('Space: Pebble & Pine');
    // Its focus ring is rounded like the profile button's
    expect(document.activeElement).toHaveStyle({ borderRadius: lightTheme.borderRadius });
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

  it('hides the tooltip while the menu is open, so it does not cover the items', async () => {
    const { user } = renderMenu();

    const trigger = await screen.findByRole('button', { name: 'Space: Control center' });
    await user.hover(trigger);
    expect(await screen.findAllByRole('tooltip')).not.toHaveLength(0);

    await user.click(trigger);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    // The pointer leaves the trigger and comes back while the menu is open. The modal menu blocks
    // pointer events in Chrome, which user-event follows, so this sends them directly
    fireEvent.pointerOut(trigger, { relatedTarget: document.body, pointerType: 'mouse' });
    fireEvent.pointerOver(trigger, { relatedTarget: document.body, pointerType: 'mouse' });
    fireEvent.pointerMove(trigger, { pointerType: 'mouse' });

    expect(await screen.findByRole('menu')).toBeInTheDocument();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    // And it shows again once the menu is closed
    await user.keyboard('[Escape]');
    await user.unhover(trigger);
    await user.hover(trigger);

    expect(await screen.findAllByRole('tooltip')).not.toHaveLength(0);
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

  it('lets the mobile menu close once an item is selected, unless the item keeps it open', async () => {
    const onItemSelect = jest.fn();
    const mainNav = new MainNav();
    mainNav.addMenu({
      id: 'spaces',
      Component: ({ showLabel }) => (
        <MainNavMenu label="Space" current={CONTROL_CENTER} showLabel={showLabel}>
          <MainNavMenu.Item onSelect={(event) => event.preventDefault()}>
            Stays open
          </MainNavMenu.Item>
          <MainNavMenu.Item onSelect={() => onSelect('france')}>France</MainNavMenu.Item>
        </MainNavMenu>
      ),
    });

    const { user } = render(<NavMenus showLabel onItemSelect={onItemSelect} />, {
      providerOptions: { mainNav },
    });

    await user.click(await screen.findByRole('button', { name: 'Space: Control center' }));
    await user.click(screen.getByRole('menuitem', { name: 'Stays open' }));

    expect(onItemSelect).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeInTheDocument();

    await user.click(screen.getByRole('menuitem', { name: 'France' }));

    expect(onSelect).toHaveBeenCalledWith('france');
    expect(onItemSelect).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape', async () => {
    const { user } = renderMenu();

    await user.click(await screen.findByRole('button', { name: 'Space: Control center' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();

    await user.keyboard('[Escape]');

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});
