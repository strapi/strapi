import { Flex, Menu, Typography, VisuallyHidden } from '@strapi/design-system';
import { useIntl } from 'react-intl';
import { styled, useTheme } from 'styled-components';

import { useStrapiApp } from '../../features/StrapiApp';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import { useRBAC } from '../../hooks/useRBAC';

import { NavLink } from './NavLink';

import type { MainNavMenuArgs } from '../../core/apis/MainNav';

const MenuTrigger = styled(Menu.Trigger)`
  padding: 0;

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

const NO_PERMISSIONS: NonNullable<MainNavMenuArgs['permissions']> = [];

interface NavMenuProps {
  menu: MainNavMenuArgs;
  showLabel: boolean;
}

const NavMenu = ({
  menu: { permissions = NO_PERMISSIONS, Component },
  showLabel,
}: NavMenuProps) => {
  const { allowedActions, isLoading } = useRBAC(permissions);

  if (permissions.length > 0 && (isLoading || !Object.values(allowedActions).some(Boolean))) {
    return null;
  }

  // Not rendered before the permission check, so the component only runs for users who see it, as
  // it may fetch data
  return <Component showLabel={showLabel} />;
};

interface MainNavMenuProps {
  /** Read before the current value in the tooltip and accessible name, e.g. "Space" */
  label: string;
  /** `null` hides the menu, or shows a placeholder while `loading` */
  current: {
    /** For example "Control center", read as "Space: Control center" */
    label: string;
    /** Shown in the trigger, for example the avatar of the current space */
    icon: React.ReactNode;
  } | null;
  /** Shows a placeholder while `current` is `null`, for example while its data loads */
  loading?: boolean;
  /** Shows the value without a menu, for example when there is nothing to switch to */
  readOnly?: boolean;
  /** Pass on the `showLabel` the menu component receives */
  showLabel: boolean;
  /** `Menu.Item`, `Menu.Label` and `Menu.Separator`. Selecting an item closes the menu */
  children?: React.ReactNode;
}

/**
 * A menu at the bottom of the main navigation, drawn like the profile menu: a round icon with the
 * current value, its name in a tooltip, or next to it in the mobile menu, and a ring while open
 */
const MainNavMenu = ({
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

  if (!current) {
    if (!loading) {
      return null;
    }

    const loadingName = formatMessage(
      { id: 'app.components.LeftMenu.menu.loading', defaultMessage: '{label}: loading' },
      { label }
    );

    return (
      // 1080px is `theme.breakpoints.large`, where the trigger is a 4rem square
      <div className="flex items-center gap-3 min-[1080px]:size-10 min-[1080px]:justify-center">
        <span
          aria-hidden
          className="block size-8 shrink-0 animate-pulse rounded-full motion-reduce:animate-none"
          style={{ background: theme.colors.neutral150 }}
        />
        {/* In the mobile menu, the menu name shows while the value loads */}
        {showLabel ? (
          <Typography variant="omega" textColor="neutral500">
            {label}
          </Typography>
        ) : null}
        <VisuallyHidden tag="span">{loadingName}</VisuallyHidden>
      </div>
    );
  }

  const name = formatMessage(
    { id: 'app.components.LeftMenu.menu.current', defaultMessage: '{label}: {current}' },
    { label, current: current.label }
  );

  const value = (
    <Flex alignItems="center" gap={3}>
      {/* The ring shows while the trigger, the `nav-menu` group, is open, and not under any open
          ancestor like the mobile menu. An outline with an offset leaves a gap that shows the
          navigation background, tinted or not. Its colour comes from the admin theme, which apps
          can customise */}
      <span
        aria-hidden
        className="flex size-8 items-center justify-center rounded-full group-data-[state=open]/nav-menu:outline-2 group-data-[state=open]/nav-menu:outline-offset-2"
        style={{ outlineColor: theme.colors.primary600 }}
      >
        {current.icon}
      </span>
      {showLabel ? (
        <Typography variant="omega">{name}</Typography>
      ) : (
        <VisuallyHidden tag="span">{name}</VisuallyHidden>
      )}
    </Flex>
  );

  // With its label shown, as in the mobile menu, the value needs no tooltip
  const withTooltip = (node: React.ReactNode) =>
    showLabel ? node : <NavLink.Tooltip label={name}>{node}</NavLink.Tooltip>;

  if (readOnly) {
    // 1080px is `theme.breakpoints.large`, where the trigger is a 4rem square too
    return withTooltip(
      <div className="flex items-center min-[1080px]:size-10 min-[1080px]:justify-center">
        {value}
      </div>
    );
  }

  return (
    <Menu.Root>
      {withTooltip(
        <MenuTrigger
          className="group/nav-menu"
          endIcon={null}
          fullWidth
          justifyContent="flex-start"
        >
          {value}
        </MenuTrigger>
      )}
      <MenuContent popoverPlacement={isDesktop ? 'right-end' : 'top-start'} zIndex={3}>
        {children}
      </MenuContent>
    </Menu.Root>
  );
};

interface NavMenusProps {
  /** Shows the name next to the trigger icon, as in the mobile menu */
  showLabel?: boolean;
}

/**
 * The menus plugins add at the bottom of the main navigation, above the profile menu
 */
const NavMenus = ({ showLabel = false }: NavMenusProps) => {
  const menus = useStrapiApp('NavMenus', (state) => state.mainNav.menus);

  return (
    <>
      {menus.map((menu) => (
        <NavMenu key={menu.id} menu={menu} showLabel={showLabel} />
      ))}
    </>
  );
};

export { NavMenus, MainNavMenu };
export type { MainNavMenuProps };
