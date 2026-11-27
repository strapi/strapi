/* eslint-disable check-file/filename-naming-convention */

import invariant from 'invariant';

import type { Permission } from '../../../../shared/contracts/shared';

interface MainNavMenuComponentProps {
  /** True in the mobile burger menu, where the name shows next to the icon instead of a tooltip */
  showLabel: boolean;
}

interface MainNavMenuArgs {
  id: string;
  /** The menu shows when the user has one of them at least. All users see it without */
  permissions?: Permission[];
  /**
   * Renders the menu, usually with `unstable_MainNavMenu`, which draws the trigger and the menu
   * like the profile menu. Rendering `null` hides it
   */
  Component: React.ComponentType<MainNavMenuComponentProps>;
}

class MainNav {
  menus: MainNavMenuArgs[] = [];
  private isLocked = false;

  /**
   * Called once the admin renders: the navigation reads the registry on every render, so menus
   * added later would not show until something re-renders it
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
}

export { MainNav };
export type { MainNavMenuArgs, MainNavMenuComponentProps };
