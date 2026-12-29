# @strapi/design-system on HeroUI

Libre Strapi's version of `@strapi/design-system`. It exports the same names, with the same props, as `@strapi/design-system` 2.7.0, so the admin and existing plugins need no change. What differs is how they look: they use the [HeroUI](https://heroui.com) theme and styles.

- `src/components/` draws the components with HeroUI. Anything that opens, closes or composes with a trigger keeps the Radix behaviour of the original, because plugins pass Radix props and refs through it.
- Every other export comes from the original package, installed as `@strapi/design-system-base`, and follows the theme in `src/theme.ts`.
- `scripts/build-css.mjs` compiles the HeroUI CSS for the admin, where `1rem` is `10px`. Its variables get a `--hero-` prefix, as the original package already uses names such as `--accent` with another meaning.

The original package is MIT licensed by Strapi Solutions SAS. HeroUI is licensed under Apache 2.0.
