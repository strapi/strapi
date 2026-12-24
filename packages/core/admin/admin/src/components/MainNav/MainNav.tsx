import * as React from 'react';

import { Flex, FlexProps } from '@strapi/design-system';
import { styled } from 'styled-components';

import { GLOBAL_BANNERS_HEIGHT } from '../../constants/theme';
import { useStrapiApp } from '../../features/StrapiApp';

import { PluginErrorBoundary } from './PluginErrorBoundary';

/**
 * With a tint, `--main-nav-tint` holds the colour: a light wash of it on the navigation, and the
 * active link in it. Mixed with the theme's own colours, so it works in light and dark mode. Icons
 * are a shade darker than without a tint, and the active one is half the tint, half the theme
 * text colour, so they keep a 3:1 contrast on the wash with light tints too
 */
const MainNavWrapper = styled(Flex)`
  border-bottom: 1px solid ${({ theme }) => theme.colors.neutral150};
  position: sticky;
  max-height: 100%;
  height: auto;
  z-index: 4;

  ${({ theme }) => theme.breakpoints.large} {
    border-bottom: none;
    border-right: 1px solid ${({ theme }) => theme.colors.neutral150};
    /* The global banners sit above the navigation and take their own height. */
    height: calc(100dvh - ${GLOBAL_BANNERS_HEIGHT});
  }

  &[data-tinted] {
    --main-nav-line: color-mix(
      in srgb,
      var(--main-nav-tint) 30%,
      ${({ theme }) => theme.colors.neutral150}
    );
    background: color-mix(
      in srgb,
      var(--main-nav-tint) 12%,
      ${({ theme }) => theme.colors.neutral0}
    );
    border-color: var(--main-nav-line);

    /* The lines inside it, under the logo and above the profile menu, take the border colour */
    [data-main-nav-line] {
      border-color: var(--main-nav-line);
    }

    [data-main-nav-line][role='separator'] {
      background-color: var(--main-nav-line);
    }

    a {
      background: transparent;
    }

    /* Only the link icon: badges, like the license lightning, keep their own colour */
    a:not(.active) > svg path {
      fill: ${({ theme }) => theme.colors.neutral600};
    }

    /*
     * The theme hover colour under the same wash, so hover shows as much as without a tint. Menu
     * triggers, like the profile menu, and the mobile burger button hover like the links
     */
    a:hover,
    button[aria-haspopup='menu']:hover,
    button[aria-controls='burger-menu']:hover {
      background: color-mix(
        in srgb,
        var(--main-nav-tint) 12%,
        ${({ theme }) => theme.colors.neutral100}
      );
    }

    a.active {
      background: color-mix(
        in srgb,
        var(--main-nav-tint) 22%,
        ${({ theme }) => theme.colors.neutral0}
      );

      > svg path {
        fill: color-mix(
          in srgb,
          var(--main-nav-tint) 50%,
          ${({ theme }) => theme.colors.neutral800}
        );
      }
    }
  }
`;

/**
 * `CSS.supports` accepts these as a colour. `color-mix()` cannot use CSS-wide keywords. It can use
 * `var()` and `env()`, but they cannot be checked before render, and one that does not resolve
 * makes every tinted rule invalid, and the navigation transparent
 */
const NOT_A_COLOUR = /^(inherit|initial|unset|revert|revert-layer)$|\b(var|env)\(/i;

/**
 * A value that is not a colour would make every `color-mix()` rule invalid, and the navigation
 * transparent. Checks the type too, as JS plugins can pass `false`, as in `tinted && color`.
 * Accepted where the browser cannot check it
 */
const isColor = (value: unknown): value is string =>
  typeof value === 'string' &&
  !NOT_A_COLOUR.test(value.trim()) &&
  (typeof CSS === 'undefined' ||
    typeof CSS.supports !== 'function' ||
    CSS.supports('color', value));

type ReportTint = (color: unknown) => void;

const TintContext = React.createContext<ReportTint | null>(null);

interface MainNavTintProps {
  /** A CSS colour, such as `#2e5e3a`, or `null` for no tint */
  color: string | null;
}

/**
 * Tints the main navigation, from a component added with `unstable_addMainNavTint`. The colour is
 * reported in a layout effect, before the browser paints, so the navigation never shows untinted
 * first
 */
const MainNavTint = ({ color }: MainNavTintProps) => {
  const report = React.useContext(TintContext);

  React.useLayoutEffect(() => {
    report?.(color);

    return () => report?.(null);
  }, [report, color]);

  return null;
};

/**
 * Renders the tint components out of sight and returns the colour of the first one that reports
 * one. The registry is locked once the admin renders, so the tints do not change. A tint that
 * fails to render is skipped, and one that suspends applies once it is ready
 */
const useMainNavTint = () => {
  const tints = useStrapiApp('MainNav', (state) => state.unstable_mainNav.tints);
  const [colors, setColors] = React.useState<Record<string, unknown>>({});

  const reporters = React.useMemo(
    () =>
      Object.fromEntries(
        tints.map(({ id }): [string, ReportTint] => [
          id,
          (color) =>
            setColors((prev) => (Object.is(prev[id], color) ? prev : { ...prev, [id]: color })),
        ])
      ),
    [tints]
  );

  const tint = tints.map(({ id }) => colors[id]).find(isColor) ?? null;

  const slots = (
    <div hidden>
      {tints.map(({ id, Component }) => (
        <TintContext.Provider key={id} value={reporters[id]}>
          <PluginErrorBoundary name={`tint "${id}"`}>
            {/* A lazy or suspending tint waits here, not in the Suspense above the navigation */}
            <React.Suspense fallback={null}>
              <Component />
            </React.Suspense>
          </PluginErrorBoundary>
        </TintContext.Provider>
      ))}
    </div>
  );

  return { tint, slots };
};

const MainNav = ({ style, children, ...props }: FlexProps<'nav'>) => {
  const { tint, slots } = useMainNavTint();

  return (
    <MainNavWrapper
      alignItems="normal"
      tag="nav"
      background="neutral0"
      direction={{
        initial: 'row',
        large: 'column',
      }}
      width={{
        initial: '100dvw',
        large: 10,
      }}
      data-tinted={tint ? '' : undefined}
      style={tint ? { ...style, ['--main-nav-tint' as string]: tint } : style}
      {...props}
    >
      {children}
      {slots}
    </MainNavWrapper>
  );
};

export { MainNav, MainNavTint };
export type { MainNavTintProps };
