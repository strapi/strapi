/* eslint-disable check-file/filename-naming-convention */

import invariant from 'invariant';

interface MainNavMenuComponentProps {
  /** True in the mobile burger menu, where the name shows next to the icon instead of a tooltip */
  showLabel: boolean;
}

interface MainNavMenuArgs {
  id: string;
  /**
   * Renders the menu, usually with `unstable_MainNavMenu`, which draws the trigger and the menu
   * like the profile menu. Rendering `null` hides it, for example for users who should not see it
   */
  Component: React.ComponentType<MainNavMenuComponentProps>;
}

interface MainNavTintArgs {
  id: string;
  /**
   * Renders `unstable_MainNavTint` with the colour to tint the main navigation with, or `null`.
   * Rendered out of sight, inside the navigation
   */
  Component: React.ComponentType;
}

class MainNav {
  menus: MainNavMenuArgs[] = [];
  tints: MainNavTintArgs[] = [];
  private isLocked = false;

  /**
   * Called once the admin renders: the navigation reads the registry when it renders, so a menu
   * or a tint added later would not show
   */
  lock = () => {
    this.isLocked = true;
  };

  addMenu = (menu: MainNavMenuArgs) => {
    invariant(
      !this.isLocked,
      'Main navigation menus must be added in register, before the admin renders'
    );
    invariant(menu.id, 'An id must be provided');
    invariant(menu.Component, 'A Component must be provided');
    invariant(
      !this.menus.some(({ id }) => id === menu.id),
      `A main navigation menu with the id "${menu.id}" has already been added`
    );

    this.menus.push(menu);
  };

  addTint = (tint: MainNavTintArgs) => {
    invariant(
      !this.isLocked,
      'Main navigation tints must be added in register, before the admin renders'
    );
    invariant(tint.id, 'An id must be provided');
    invariant(tint.Component, 'A Component must be provided');
    invariant(
      !this.tints.some(({ id }) => id === tint.id),
      `A main navigation tint with the id "${tint.id}" has already been added`
    );

    this.tints.push(tint);
  };
}

export { MainNav };
export type { MainNavMenuArgs, MainNavMenuComponentProps, MainNavTintArgs };
