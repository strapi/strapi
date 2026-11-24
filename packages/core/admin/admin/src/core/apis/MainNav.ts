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

/** A hook that returns a CSS colour to tint the main navigation with, or `null` */
type UseMainNavTint = () => string | null;

class MainNav {
  menus: MainNavMenuArgs[] = [];
  tints: UseMainNavTint[] = [];
  private isLocked = false;

  /**
   * Called once the admin renders: the navigation reads the registry on every render, so a menu
   * added later would not show, and a tint added later would change the hooks it calls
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

  addTint = (useTint: UseMainNavTint) => {
    invariant(
      !this.isLocked,
      'Main navigation tints must be added in register, before the admin renders'
    );
    invariant(typeof useTint === 'function', 'A tint must be a hook that returns a colour or null');

    this.tints.push(useTint);
  };
}

export { MainNav };
export type { MainNavMenuArgs, MainNavMenuComponentProps, UseMainNavTint };
