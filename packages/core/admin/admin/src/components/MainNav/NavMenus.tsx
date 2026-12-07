import * as React from 'react';

import { Flex, Menu, Typography, VisuallyHidden } from '@strapi/design-system';
import { cn } from '@strapi/design-system/next';
import { useIntl } from 'react-intl';
import { styled, useTheme } from 'styled-components';

import { useStrapiApp } from '../../features/StrapiApp';
import { useIsDesktop } from '../../hooks/useMediaQuery';

import { NavLink } from './NavLink';
import { PluginErrorBoundary } from './PluginErrorBoundary';

import type { MainNavMenuArgs } from '../../core/apis/MainNav';

const MenuTrigger = styled(Menu.Trigger)`
  padding: 0;

  /* Lets a long name shrink to its ellipsis in the mobile menu */
  & > span {
    min-width: 0;
  }

  ${({ theme }) => theme.breakpoints.large} {
    width: 4rem;
    height: 4rem;
    justify-content: center;
  }
`;

const MenuContent = styled(Menu.Content)`
  max-height: min(48rem, 70dvh);
  min-width: 24rem;
`;

interface NavMenuProps {
  menu: MainNavMenuArgs;
  showLabel: boolean;
}

const NavMenu = ({ menu: { id, Component }, showLabel }: NavMenuProps) => {
  // The box keeps the plugin component to the size of the trigger, like the profile menu's, and
  // clips anything larger. It is 4px larger on each side for the focus ring, and the tooltip and
  // menu render outside it. Its content is centred, as a read-only value is shorter than the
  // trigger. Without content, it takes no space, as when the component fails, or while it suspends.
  return (
    <div
      className={cn(
        '-m-1 flex items-center overflow-hidden p-1 empty:hidden',
        showLabel ? 'h-12 self-stretch [contain:inline-size]' : 'size-12 justify-center'
      )}
    >
      <PluginErrorBoundary name={`menu "${id}"`}>
        {/* A lazy or suspending component waits here, not in the Suspense above the navigation,
            which would show the loading page in place of every page */}
        <React.Suspense fallback={null}>
          <Component showLabel={showLabel} />
        </React.Suspense>
      </PluginErrorBoundary>
    </div>
  );
};

interface MainNavMenuProps {
  /** Read before the current value in the tooltip and accessible name, e.g. "Space" */
  label: string;
  /** `null` hides the menu */
  current: {
    /** For example "Control center", read as "Space: Control center" */
    label: string;
    /** Shown in the trigger, for example the avatar of the current space */
    icon: React.ReactNode;
  } | null;
  /** Shows a placeholder instead of the menu, for example while its data first loads */
  loading?: boolean;
  /** Shows the value without a menu, for example when there is nothing to switch to */
  readOnly?: boolean;
  /** Pass on the `showLabel` the menu component receives */
  showLabel: boolean;
  /**
   * `MainNavMenu.Item`, `MainNavMenu.Label` and `MainNavMenu.Separator`. Selecting an item closes
   * the menu
   */
  children?: React.ReactNode;
}

/**
 * A menu at the bottom of the main navigation, drawn like the profile menu: the icon of the current
 * value, and its name in a tooltip, or next to it in the mobile menu
 */
const MainNavMenuImpl = ({
  label,
  current,
  loading = false,
  readOnly = false,
  showLabel,
  children,
}: MainNavMenuProps) => {
  const { formatMessage } = useIntl();
  const isDesktop = useIsDesktop();
  const theme = useTheme();
  const [isMenuOpen, setIsMenuOpen] = React.useState(false);
  const [isTooltipOpen, setIsTooltipOpen] = React.useState(false);

  if (loading) {
    const loadingName = formatMessage(
      { id: 'app.components.LeftMenu.menu.loading', defaultMessage: '{label}: loading' },
      { label }
    );

    return (
      // 1080px is `theme.breakpoints.large`, where the trigger is a 4rem square
      <div className="flex min-w-0 items-center gap-3 min-[1080px]:size-10 min-[1080px]:justify-center">
        <span
          aria-hidden
          className="block size-8 shrink-0 animate-pulse rounded-full motion-reduce:animate-none"
          style={{ background: theme.colors.neutral150 }}
        />
        {/* In the mobile menu, the menu name shows while the value loads */}
        {showLabel ? (
          <Typography variant="omega" textColor="neutral500" ellipsis>
            {label}
          </Typography>
        ) : null}
        <VisuallyHidden tag="span">{loadingName}</VisuallyHidden>
      </div>
    );
  }

  if (!current) {
    return null;
  }

  const name = formatMessage(
    { id: 'app.components.LeftMenu.menu.current', defaultMessage: '{label}: {current}' },
    { label, current: current.label }
  );

  const value = (
    // One line, cut with an ellipsis: the box around plugin menus clips a second line
    <Flex alignItems="center" gap={3} minWidth={0}>
      <span aria-hidden className="flex size-8 items-center justify-center">
        {current.icon}
      </span>
      {showLabel ? (
        <Typography variant="omega" ellipsis>
          {name}
        </Typography>
      ) : (
        <VisuallyHidden tag="span">{name}</VisuallyHidden>
      )}
    </Flex>
  );

  // With its label shown, as in the mobile menu, the value needs no tooltip. It stays closed while
  // the menu is open, where it would cover the items
  const withTooltip = (node: React.ReactNode) =>
    showLabel ? (
      node
    ) : (
      <NavLink.Tooltip
        label={name}
        open={isTooltipOpen && !isMenuOpen}
        onOpenChange={setIsTooltipOpen}
      >
        {node}
      </NavLink.Tooltip>
    );

  if (readOnly) {
    // 1080px is `theme.breakpoints.large`, where the trigger is a 4rem square too
    return withTooltip(
      // Focusable, so keyboard users can read the tooltip too. The radius rounds the focus ring
      // like the profile button's
      <div
        tabIndex={0}
        className="flex min-w-0 items-center min-[1080px]:size-10 min-[1080px]:justify-center"
        style={{ borderRadius: theme.borderRadius }}
      >
        {value}
      </div>
    );
  }

  return (
    <Menu.Root onOpenChange={setIsMenuOpen}>
      {withTooltip(
        <MenuTrigger endIcon={null} fullWidth justifyContent="flex-start">
          {value}
        </MenuTrigger>
      )}
      <MenuContent popoverPlacement={isDesktop ? 'right-end' : 'top-start'} zIndex={3}>
        {children}
      </MenuContent>
    </Menu.Root>
  );
};

// Closes the mobile menu once an item is selected, see `MainNavMenuItem`
const ItemSelectContext = React.createContext<(() => void) | undefined>(undefined);

interface NavMenusProps {
  /** Shows the name next to the trigger icon, as in the mobile menu */
  showLabel?: boolean;
  /** Called once an item is selected, to close the mobile menu around the menus */
  onItemSelect?: () => void;
}

/**
 * The menus plugins add at the bottom of the main navigation, above the profile menu
 */
const NavMenus = ({ showLabel = false, onItemSelect }: NavMenusProps) => {
  const menus = useStrapiApp('NavMenus', (state) => state.unstable_mainNav.menus);

  return (
    <ItemSelectContext.Provider value={onItemSelect}>
      {menus.map((menu) => (
        <NavMenu key={menu.id} menu={menu} showLabel={showLabel} />
      ))}
    </ItemSelectContext.Provider>
  );
};

type MenuItemProps = React.ComponentProps<typeof Menu.Item>;

// Keeps the button and link variants apart, which a plain `Omit` would merge
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type MainNavMenuItemProps = DistributiveOmit<MenuItemProps, 'onSelect'> & {
  /** Called with the select event, `event.preventDefault()` keeps the menu open */
  onSelect?: (event: Event) => void;
};

/**
 * The design system `Menu.Item`, which also closes the mobile menu once selected, unless
 * `onSelect` calls `event.preventDefault()`, which keeps the menu open
 */
const MainNavMenuItem = ({ onSelect, ...props }: MainNavMenuItemProps) => {
  const onItemSelect = React.useContext(ItemSelectContext);

  const handleSelect = (event: Event) => {
    onSelect?.(event);

    if (!event.defaultPrevented) {
      onItemSelect?.();
    }
  };

  // Radix calls `onSelect` with a DOM event for every kind of item, links included
  return <Menu.Item {...({ ...props, onSelect: handleSelect } as MenuItemProps)} />;
};

/**
 * The menu parts come from the design system `Menu`, so a plugin imports them from one place
 */
const MainNavMenu: React.FC<MainNavMenuProps> & {
  Item: typeof MainNavMenuItem;
  Label: typeof Menu.Label;
  Separator: typeof Menu.Separator;
} = Object.assign(MainNavMenuImpl, {
  Item: MainNavMenuItem,
  Label: Menu.Label,
  Separator: Menu.Separator,
});

export { NavMenus, MainNavMenu };
export type { MainNavMenuProps };
