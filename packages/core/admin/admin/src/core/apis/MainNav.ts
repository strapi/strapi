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
