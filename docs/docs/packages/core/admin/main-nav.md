---
title: Main navigation extensions
description: 'How a plugin adds a menu at the bottom of the main navigation and tints it.'
status: draft
review_notes:
  - New experimental API, written with the code; needs a maintainer review.
tags:
  - frontend
  - public-api
---

Plugins can add a menu at the bottom of the main navigation, above the profile menu, and tint the navigation with a colour. Spaces uses them to show the current space, switch to another one, and colour the navigation of a space. The code is in [`admin/src/core/apis/MainNav.ts`](https://github.com/strapi/strapi/blob/develop/packages/core/admin/admin/src/core/apis/MainNav.ts) and [`admin/src/components/MainNav/NavMenus.tsx`](https://github.com/strapi/strapi/blob/develop/packages/core/admin/admin/src/components/MainNav/NavMenus.tsx).

The API is experimental, hence the `unstable_` prefix: it can change in a minor release.

## Adding a menu

A plugin adds it in its admin `register`, with a component that renders `unstable_MainNavMenu`:

```tsx
import { unstable_MainNavMenu as MainNavMenu } from '@strapi/admin/strapi-admin';
import { useIntl } from 'react-intl';

app.unstable_addMainNavMenu({
  id: 'my-plugin.switcher',
  Component: ({ showLabel }) => {
    const { formatMessage } = useIntl();
    const { current, spaces, isLoading } = useSpaces();

    return (
      <MainNavMenu
        label={formatMessage({ id: 'my-plugin.switcher.label', defaultMessage: 'Space' })}
        current={current ? { label: current.name, icon: <SpaceTile space={current} /> } : null}
        loading={isLoading}
        readOnly={spaces.length < 2}
        showLabel={showLabel}
      >
        {spaces.map((space) => (
          <MainNavMenu.Item key={space.id} onSelect={() => switchTo(space.id)}>
            {space.name}
            {space.id === current?.id ? <Check /> : null}
          </MainNavMenu.Item>
        ))}
      </MainNavMenu>
    );
  },
});
```

- `id`: unique. Adding the same id twice throws.
- `Component`: renders the menu, and gets `showLabel`, true in the mobile burger menu. It reads its data once, for the trigger and the items. Rendering `null` hides the menu, for example for users who should not see it. Core renders it in a box the size of the trigger, 4px larger on each side for the focus ring, and clips anything larger. The tooltip and the menu render outside the box. A component that fails to render is hidden, with an error in the console, and the rest of the admin keeps working. A component that suspends, such as a `React.lazy` one, waits in its own slot.

`unstable_MainNavMenu` draws the menu like the profile menu, so plugin menus look the same:

- `label` and `current`: `label` is a translated string. The trigger shows `current.icon`, and its tooltip and accessible name read "Space: Control center". While `current` is `null`, the menu is hidden.
- `loading`: shows a round placeholder instead of the menu, whatever `current` is. Pass it while the data first loads, not while it refetches, and keep passing the last value meanwhile: `null` or `loading` closes an open menu.
- `readOnly`: shows the value with its tooltip, without a menu, for example when there is nothing to switch to. The value stays focusable, so keyboard users can read the tooltip.
- `showLabel`: pass on the prop the component receives. The name then shows next to the icon, without a tooltip.
- `children`: rendered inside the design system `Menu.Content`: `MainNavMenu.Item`, `MainNavMenu.Label` and `MainNavMenu.Separator`. `MainNavMenu.Item` is the design system `Menu.Item` that also closes the mobile burger menu once selected, even when the selection does not navigate. Calling `event.preventDefault()` in `onSelect` keeps both open. The others are the design system's `Menu` parts. It owns the placement, the keyboard and focus, and closing: on Escape, a click outside, or the selection of an item. Like the profile menu, the trigger has no open style.

A plugin can render something else than `unstable_MainNavMenu`, but the navigation then loses this consistency. Add menus in the admin `register`: once the admin renders, adding one throws. Menus show in the order plugins add them. On desktop they sit above the profile menu, and their menu opens to the right of the navigation. On mobile they show in the burger menu, above the profile menu, with their name, and render only there.

## Tinting the navigation

A plugin adds a tint in its admin `register`, with a component that renders `unstable_MainNavTint`:

```tsx
import { unstable_MainNavTint as MainNavTint } from '@strapi/admin/strapi-admin';

app.unstable_addMainNavTint({
  id: 'my-plugin.space-colour',
  Component: () => {
    const space = useCurrentSpace();

    return <MainNavTint color={space?.tintNavigation ? space.color : null} />;
  },
});
```

- `id`: unique. Adding the same id twice, or a tint once the admin renders, throws.
- `Component`: renders one `unstable_MainNavTint` with a CSS colour value, such as `#2e5e3a` or `rgb(46 94 58)`, or `null`. Core renders it out of sight, inside the navigation, so it renders on desktop and mobile, and anything else it renders stays hidden. `unstable_MainNavTint` reports the colour before the browser paints, so the navigation never shows untinted first, unless the component is lazy or suspends. A component that fails to render is skipped, with an error in the console, and one that suspends applies once it is ready.
- The first tint with a valid CSS colour wins, in the order plugins added them. Other values are skipped, including keywords like `inherit`, which `color-mix()` cannot use, and `var()` or `env()`: they cannot be checked before render, and one that does not resolve would make the navigation transparent. With none, the navigation keeps its colours. The mobile burger panel renders outside the navigation, so it is not tinted.
- Core sets the colour as `--main-nav-tint` on the navigation, and mixes it with the theme's colours with `color-mix()`: a light wash of it on the background, the border and the lines inside the navigation (under the logo, above the profile menu), and on the hover and active links. Icons turn a shade darker, and the active link icon is half the colour, half the theme's text colour, so icons keep a 3:1 contrast on the wash with light colours too. Badges on links, like the license lightning, keep their own colour. Text keeps the theme's colours, so it stays readable in light and dark mode.

## Related

- [`@strapi/admin`](./index.md): `StrapiApp` and the other admin APIs.
