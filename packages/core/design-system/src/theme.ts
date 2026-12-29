import {
  darkTheme as baseDarkTheme,
  lightTheme as baseLightTheme,
} from '@strapi/design-system-base';

import type { DefaultTheme } from 'styled-components';

/**
 * The HeroUI palette in the tokens of the Strapi theme. The keys stay the same, so that components,
 * plugins and the `config.theme` of an app work with them.
 *
 * `buttonPrimary*` is HeroUI's accent, for filled areas. `primary600` and `primary700` are darker in
 * the light theme, as they are used for text, where the accent itself is hard to read on white.
 */
const lightColors = {
  alternative100: '#f5edfd',
  alternative200: '#e4d0fa',
  alternative500: '#a56eea',
  alternative600: '#8b46dd',
  alternative700: '#7430c4',
  buttonNeutral0: '#ffffff',
  buttonPrimary500: '#2b98f8',
  buttonPrimary600: '#0485f7',
  danger100: '#ffeceb',
  danger200: '#ffc9c8',
  danger500: '#ff383c',
  danger600: '#d7202c',
  danger700: '#b0141f',
  neutral0: '#ffffff',
  neutral100: '#f5f5f5',
  neutral150: '#ebebec',
  neutral200: '#dedee0',
  neutral300: '#c5c5ca',
  neutral400: '#a1a1aa',
  neutral500: '#83838c',
  neutral600: '#65656e',
  neutral700: '#3f3f46',
  neutral800: '#18181b',
  neutral900: '#111113',
  neutral1000: '#09090b',
  primary100: '#e6f3fe',
  primary200: '#bfe0fd',
  primary500: '#2b98f8',
  primary600: '#0070db',
  primary700: '#0059b0',
  secondary100: '#e8f6fb',
  secondary200: '#bde5f3',
  secondary500: '#3fb0d3',
  secondary600: '#0e7a9c',
  secondary700: '#0a6280',
  success100: '#e4f9ec',
  success200: '#b8f0cc',
  success500: '#17c964',
  success600: '#0d7f3e',
  success700: '#0a6632',
  warning100: '#fef4e2',
  warning200: '#fce0b0',
  warning500: '#f5a524',
  warning600: '#a96a08',
  warning700: '#8a5505',
};

const darkColors: typeof lightColors = {
  alternative100: '#251a33',
  alternative200: '#3f2a5a',
  alternative500: '#a56eea',
  alternative600: '#bb8ff2',
  alternative700: '#d9c0fa',
  buttonNeutral0: '#ffffff',
  buttonPrimary500: '#2b98f8',
  buttonPrimary600: '#0485f7',
  danger100: '#331518',
  danger200: '#57201f',
  danger500: '#db3b3e',
  danger600: '#f4797a',
  danger700: '#f9a8a8',
  neutral0: '#18181b',
  neutral100: '#0a0a0c',
  neutral150: '#27272a',
  neutral200: '#323237',
  neutral300: '#52525b',
  neutral400: '#7a7a84',
  neutral500: '#93939d',
  neutral600: '#a8a8b2',
  neutral700: '#d4d4d8',
  neutral800: '#fcfcfc',
  neutral900: '#ffffff',
  neutral1000: '#ffffff',
  primary100: '#0c2440',
  primary200: '#123a66',
  primary500: '#2b98f8',
  primary600: '#5badfa',
  primary700: '#8cc6fc',
  secondary100: '#0c2a35',
  secondary200: '#134556',
  secondary500: '#3fb0d3',
  secondary600: '#69c5e2',
  secondary700: '#a5dff0',
  success100: '#0d2c1a',
  success200: '#134a29',
  success500: '#17c964',
  success600: '#4ad586',
  success700: '#92e8b5',
  warning100: '#33260d',
  warning200: '#553d11',
  warning500: '#f7b750',
  warning600: '#f7b750',
  warning700: '#fbd796',
};

/** `borderRadius` is typed as the literal '4px' in the original theme. */
const borderRadius = '12px' as unknown as DefaultTheme['borderRadius'];

export const lightTheme: DefaultTheme = {
  ...baseLightTheme,
  colors: lightColors,
  borderRadius,
  shadows: {
    ...baseLightTheme.shadows,
    filterShadow:
      '0 2px 8px 0 rgba(0, 0, 0, 0.06), 0 -6px 12px 0 rgba(0, 0, 0, 0.03), 0 14px 28px 0 rgba(0, 0, 0, 0.08)',
    popupShadow:
      '0 2px 8px 0 rgba(0, 0, 0, 0.06), 0 -6px 12px 0 rgba(0, 0, 0, 0.03), 0 14px 28px 0 rgba(0, 0, 0, 0.08)',
    tableShadow: '0 1px 2px 0 rgba(0, 0, 0, 0.04)',
  },
};

export const darkTheme: DefaultTheme = {
  ...baseDarkTheme,
  colors: darkColors,
  borderRadius,
  shadows: {
    ...baseDarkTheme.shadows,
    filterShadow: '0 14px 28px 0 rgba(0, 0, 0, 0.5)',
    popupShadow: '0 14px 28px 0 rgba(0, 0, 0, 0.5)',
    tableShadow: '0 1px 2px 0 rgba(0, 0, 0, 0.4)',
  },
};
