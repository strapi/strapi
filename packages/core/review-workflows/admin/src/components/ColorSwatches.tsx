import * as React from 'react';

import { Flex, Typography, VisuallyHidden, lightTheme } from '@strapi/design-system';
import { Check } from '@strapi/icons';
import { useIntl } from 'react-intl';
import { styled } from 'styled-components';

import { getStageColorByHex } from '../utils/colors';

/* -------------------------------------------------------------------------------------------------
 * Context
 * -----------------------------------------------------------------------------------------------*/

interface ColorSwatchesContextValue {
  name: string;
  value?: string;
  onChange: (hex: string) => void;
  disabled?: boolean;
}

const ColorSwatchesContext = React.createContext<ColorSwatchesContextValue | null>(null);

const useColorSwatches = () => {
  const context = React.useContext(ColorSwatchesContext);

  if (!context) {
    throw new Error('ColorSwatches.Item must be used within ColorSwatches.Root');
  }

  return context;
};

/* -------------------------------------------------------------------------------------------------
 * Root
 * -----------------------------------------------------------------------------------------------*/

interface RootProps {
  children: React.ReactNode;
  label: React.ReactNode;
  /**
   * The name of the selected color, shown next to the label.
   */
  valueLabel?: React.ReactNode;
  value?: string;
  onChange: (hex: string) => void;
  error?: string;
  disabled?: boolean;
  required?: boolean;
}

const Root = ({
  children,
  label,
  valueLabel,
  value,
  onChange,
  error,
  disabled,
  required,
}: RootProps) => {
  const name = React.useId();
  const errorId = `${name}-error`;

  const contextValue = React.useMemo(
    () => ({ name, value, onChange, disabled }),
    [name, value, onChange, disabled]
  );

  return (
    <Fieldset
      role="radiogroup"
      aria-invalid={Boolean(error)}
      aria-describedby={error ? errorId : undefined}
      aria-required={required}
      disabled={disabled}
    >
      <Flex tag="legend" gap={2} paddingBottom={2}>
        <Typography variant="pi" fontWeight="bold" textColor="neutral800">
          {label}
        </Typography>
        {/* Hidden from screen readers: they already announce the checked radio. */}
        {valueLabel && (
          <Typography variant="pi" textColor="neutral600" aria-hidden>
            {valueLabel}
          </Typography>
        )}
      </Flex>
      <List wrap="wrap">
        <ColorSwatchesContext.Provider value={contextValue}>
          {children}
        </ColorSwatchesContext.Provider>
      </List>
      {error && (
        <Typography id={errorId} variant="pi" textColor="danger600" paddingTop={2}>
          {error}
        </Typography>
      )}
    </Fieldset>
  );
};

/* -------------------------------------------------------------------------------------------------
 * Item
 * -----------------------------------------------------------------------------------------------*/

interface ItemProps {
  color: { hex: string; name: string };
}

const Item = ({ color: { hex, name: colorName } }: ItemProps) => {
  const { formatMessage } = useIntl();
  const { name, value, onChange, disabled } = useColorSwatches();

  const { themeColorName } = getStageColorByHex(hex) ?? {};
  const isSelected = value?.toUpperCase() === hex.toUpperCase();
  const colorLabel = formatMessage(
    { id: 'Settings.review-workflows.stage.color.name', defaultMessage: '{name}' },
    { name: colorName }
  );

  return (
    <Swatch title={colorLabel}>
      <input
        type="radio"
        name={name}
        value={hex}
        checked={isSelected}
        disabled={disabled}
        onChange={() => onChange(hex)}
      />
      <Dot
        $color={hex}
        $isLight={isLightStageColor(themeColorName)}
        $hasBorder={themeColorName === 'neutral0'}
      >
        {isSelected && <Check aria-hidden width="1.2rem" height="1.2rem" />}
      </Dot>
      <VisuallyHidden>{colorLabel}</VisuallyHidden>
    </Swatch>
  );
};

const isLightStageColor = (themeColorName?: string | null) =>
  !!themeColorName && (themeColorName.endsWith('200') || themeColorName === 'neutral0');

/* -------------------------------------------------------------------------------------------------
 * Styles
 * -----------------------------------------------------------------------------------------------*/

const Fieldset = styled.fieldset`
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
`;

const List = styled(Flex)`
  margin: -0.4rem;
`;

const Dot = styled.span<{ $color: string; $isLight: boolean; $hasBorder: boolean }>`
  display: flex;
  align-items: center;
  justify-content: center;
  width: 2.8rem;
  height: 2.8rem;
  border-radius: 50%;
  /* The dot sits above the invisible radio: let clicks through so they land on the radio. */
  pointer-events: none;
  border: 1px solid
    ${({ $hasBorder, theme }) => ($hasBorder ? theme.colors.neutral200 : 'transparent')};
  background: ${({ $color }) => $color};
  /* Swatches keep their light theme colors in dark mode, so the check uses fixed light theme colors
     too: the theme's neutrals swap in dark mode and would lose contrast. */
  color: ${({ $isLight }) =>
    $isLight ? lightTheme.colors.neutral800 : lightTheme.colors.neutral0};
`;

const Swatch = styled.label`
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 3.6rem;
  height: 3.6rem;
  border-radius: 50%;
  cursor: pointer;

  /* The dot pops out on hover and sinks back a little when pressed. */
  @media (prefers-reduced-motion: no-preference) {
    ${Dot} {
      transition:
        transform 150ms ease-out,
        box-shadow 150ms ease-out;
    }
  }

  &:not(:has(input:disabled)):hover ${Dot} {
    transform: scale(1.15);
    box-shadow: ${({ theme }) => theme.shadows.filterShadow};
  }

  &:not(:has(input:disabled)):active ${Dot} {
    transform: scale(1.05);
  }

  input {
    position: absolute;
    inset: 0;
    margin: 0;
    opacity: 0;
    cursor: inherit;
  }

  &:has(input:focus-visible) ${Dot} {
    outline: 2px solid ${({ theme }) => theme.colors.primary600};
    outline-offset: 2px;
  }

  &:has(input:disabled) {
    cursor: not-allowed;
    opacity: 0.5;
  }
`;

const ColorSwatches = { Root, Item };

export { ColorSwatches };
export type { RootProps as ColorSwatchesRootProps, ItemProps as ColorSwatchesItemProps };
