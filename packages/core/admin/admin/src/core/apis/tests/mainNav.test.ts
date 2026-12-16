import { MainNav, type MainNavMenuArgs } from '../MainNav';

const menu = (args: Partial<MainNavMenuArgs> = {}): MainNavMenuArgs => ({
  id: 'spaces',
  Component: () => null,
  ...args,
});

describe('MainNav', () => {
  test('adds menus in the order plugins add them', () => {
    const mainNav = new MainNav();

    mainNav.addMenu(menu());
    mainNav.addMenu(menu({ id: 'environments' }));

    expect(mainNav.menus.map(({ id }) => id)).toEqual(['spaces', 'environments']);
  });

  test('refuses a menu without a component, and a menu added twice', () => {
    const mainNav = new MainNav();
    mainNav.addMenu(menu());

    expect(() => mainNav.addMenu(menu({ id: 'other', Component: undefined as never }))).toThrow(
      'A Component must be provided'
    );
    expect(() => mainNav.addMenu(menu())).toThrow(
      'A main navigation menu with the id "spaces" has already been added'
    );
    expect(mainNav.menus).toHaveLength(1);
  });

  it('refuses menus added once the admin has rendered', () => {
    const mainNav = new MainNav();
    mainNav.lock();

    expect(() => mainNav.addMenu(menu())).toThrow(
      'Main navigation menus must be added in register'
    );
  });

  test('keeps the tints in the order plugins add them, and refuses a wrong or late one', () => {
    const mainNav = new MainNav();
    const spaces = { id: 'spaces', Component: () => null };
    const environments = { id: 'environments', Component: () => null };

    mainNav.addTint(spaces);
    mainNav.addTint(environments);

    expect(mainNav.tints).toEqual([spaces, environments]);
    expect(() => mainNav.addTint({ id: 'other', Component: undefined as never })).toThrow(
      'A Component must be provided'
    );
    expect(() => mainNav.addTint(spaces)).toThrow(
      'A main navigation tint with the id "spaces" has already been added'
    );

    mainNav.lock();
    expect(() => mainNav.addTint({ id: 'late', Component: () => null })).toThrow(
      'Main navigation tints must be added in register'
    );
  });
});
