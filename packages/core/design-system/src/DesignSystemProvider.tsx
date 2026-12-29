import * as Base from '@strapi/design-system-base';
import { createGlobalStyle } from 'styled-components';

import { lightTheme } from './theme';

/**
 * Gives the HeroUI styles the colors of the Strapi theme, so that an app that changes its theme in
 * `src/admin/app` also changes the HeroUI components. HeroUI derives the rest, such as the hover
 * colors, from these.
 */
const HeroVariables = createGlobalStyle`
  html:root {
    --hero-accent: ${({ theme }) => theme.colors.buttonPrimary600};
    --hero-accent-foreground: ${({ theme }) => theme.colors.buttonNeutral0};
    --hero-background: ${({ theme }) => theme.colors.neutral100};
    --hero-foreground: ${({ theme }) => theme.colors.neutral800};
    --hero-surface: ${({ theme }) => theme.colors.neutral0};
    --hero-overlay: ${({ theme }) => theme.colors.neutral0};
    --hero-muted: ${({ theme }) => theme.colors.neutral600};
    --hero-default: ${({ theme }) => theme.colors.neutral150};
    --hero-default-foreground: ${({ theme }) => theme.colors.neutral800};
    --hero-field-background: ${({ theme }) => theme.colors.neutral0};
    --hero-field-foreground: ${({ theme }) => theme.colors.neutral800};
    --hero-field-border: ${({ theme }) => theme.colors.neutral300};
    --hero-field-border-width: 1px;
    --hero-border: ${({ theme }) => theme.colors.neutral200};
    --hero-separator: ${({ theme }) => theme.colors.neutral150};
    --hero-danger: ${({ theme }) => theme.colors.danger500};
    --hero-success: ${({ theme }) => theme.colors.success500};
    --hero-warning: ${({ theme }) => theme.colors.warning500};
    --hero-radius: 0.8rem;
  }
`;

const DesignSystemProvider = ({
  children,
  theme = lightTheme,
  ...props
}: Base.DesignSystemProviderProps) => (
  <Base.DesignSystemProvider {...props} theme={theme}>
    <HeroVariables />
    {children}
  </Base.DesignSystemProvider>
);

export { DesignSystemProvider };
