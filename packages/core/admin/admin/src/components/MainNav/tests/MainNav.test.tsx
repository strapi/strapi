import * as React from 'react';

import { act, render, screen } from '@tests/utils';

import { MainNav as MainNavApi } from '../../../core/apis/MainNav';
import { MainNav, MainNavTint } from '../MainNav';

// `unknown`, as a JS plugin can pass anything
const renderTinted = (...colors: unknown[]) => {
  const mainNav = new MainNavApi();
  colors.forEach((color, index) =>
    mainNav.addTint({
      id: `tint-${index}`,
      Component: () => <MainNavTint color={color as string | null} />,
    })
  );

  return render(<MainNav />, { providerOptions: { mainNav } });
};

describe('MainNav', () => {
  it('is not tinted without a tint', () => {
    renderTinted();

    const nav = screen.getByRole('navigation');

    expect(nav).not.toHaveAttribute('data-tinted');
    expect(nav.style.getPropertyValue('--main-nav-tint')).toBe('');
  });

  it('is not tinted when every tint is null', () => {
    renderTinted(null);

    expect(screen.getByRole('navigation')).not.toHaveAttribute('data-tinted');
  });

  it('takes the colour of the first tint that has one, as soon as it renders', () => {
    renderTinted(null, '#2e7d32', '#c62828');

    // Checked right after the render, with no waiting: the colour is reported before paint
    const nav = screen.getByRole('navigation');

    expect(nav).toHaveAttribute('data-tinted');
    expect(nav.style.getPropertyValue('--main-nav-tint')).toBe('#2e7d32');
  });

  it('follows a colour that changes, and drops it once null', () => {
    let color: string | null = '#2e7d32';
    const listeners = new Set<() => void>();
    const subscribe = (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    const setColor = (next: string | null) =>
      act(() => {
        color = next;
        listeners.forEach((listener) => listener());
      });

    const mainNav = new MainNavApi();
    mainNav.addTint({
      id: 'spaces',
      Component: () => <MainNavTint color={React.useSyncExternalStore(subscribe, () => color)} />,
    });

    render(<MainNav />, { providerOptions: { mainNav } });
    const nav = screen.getByRole('navigation');

    setColor('#5b3ea8');
    expect(nav.style.getPropertyValue('--main-nav-tint')).toBe('#5b3ea8');

    setColor(null);
    expect(nav).not.toHaveAttribute('data-tinted');
  });

  it('keeps what a tint component renders out of sight', () => {
    const mainNav = new MainNavApi();
    mainNav.addTint({
      id: 'spaces',
      Component: () => (
        <>
          <span>Space colour</span>
          <MainNavTint color="#2e7d32" />
        </>
      ),
    });

    render(<MainNav />, { providerOptions: { mainNav } });

    expect(screen.getByText('Space colour')).not.toBeVisible();
  });

  it('skips a tint that fails to render, and keeps the admin working', () => {
    // React and the boundary both report the error
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
    const mainNav = new MainNavApi();
    mainNav.addTint({
      id: 'broken',
      Component: () => {
        throw new Error('Broken tint');
      },
    });
    mainNav.addTint({ id: 'spaces', Component: () => <MainNavTint color="#7536e5" /> });

    try {
      render(<MainNav />, { providerOptions: { mainNav } });

      expect(screen.getByRole('navigation').style.getPropertyValue('--main-nav-tint')).toBe(
        '#7536e5'
      );
      expect(consoleError).toHaveBeenCalledWith(
        'The main navigation tint "broken" failed to render and is hidden.',
        expect.objectContaining({ message: 'Broken tint' })
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it('lets a tint that suspends wait on its own, and applies the next one', () => {
    const mainNav = new MainNavApi();
    mainNav.addTint({
      id: 'lazy',
      // Never resolves, like a lazy component still loading
      Component: React.lazy(() => new Promise<never>(() => {})),
    });
    mainNav.addTint({ id: 'spaces', Component: () => <MainNavTint color="#7536e5" /> });

    render(<MainNav />, { providerOptions: { mainNav } });

    expect(screen.getByRole('navigation').style.getPropertyValue('--main-nav-tint')).toBe(
      '#7536e5'
    );
  });

  it('skips a tint that is not a colour, or that color-mix() cannot use', () => {
    // jsdom has no CSS.supports. Browsers also accept CSS-wide keywords and var() as a colour
    const supports = jest.fn((property: string, value: string) => value !== 'space-green');
    Object.defineProperty(CSS, 'supports', { value: supports, configurable: true });

    try {
      // `false` is what a JS plugin passing `tinted && color` gives
      renderTinted(false, 'space-green', 'inherit', 'var(--space-color)', '#2e7d32');

      expect(screen.getByRole('navigation').style.getPropertyValue('--main-nav-tint')).toBe(
        '#2e7d32'
      );
      expect(supports).toHaveBeenCalledWith('color', 'space-green');
    } finally {
      // @ts-expect-error - removes the stub
      delete CSS.supports;
    }
  });

  it('darkens the link icon but leaves its badge colour alone', () => {
    const mainNav = new MainNavApi();
    mainNav.addTint({ id: 'spaces', Component: () => <MainNavTint color="#2e7d32" /> });

    render(
      <MainNav>
        <a href="/content-manager">
          <svg>
            <path data-testid="link-icon" />
          </svg>
          <span>
            <svg>
              <path data-testid="badge-icon" />
            </svg>
          </span>
        </a>
      </MainNav>,
      { providerOptions: { mainNav } }
    );

    expect(getComputedStyle(screen.getByTestId('link-icon')).fill).toBe('#666687');
    // The badge keeps the colour it sets itself, here none
    expect(getComputedStyle(screen.getByTestId('badge-icon')).fill).toBe('');
  });
});
