import * as React from 'react';

import * as Base from '@strapi/design-system-base';

import { cx } from '../utils';

import { Spinner } from './Loader';
import { Tooltip } from './Tooltip';

type Variant = NonNullable<Base.ButtonProps['variant']>;

const VARIANT_CLASSES: Record<Variant, string> = {
  default: 'button--primary',
  secondary: 'button--secondary',
  tertiary: 'button--tertiary',
  ghost: 'button--ghost',
  danger: 'button--danger',
  'danger-light': 'button--danger-soft',
  success: 'button--success',
  'success-light': 'button--success-soft',
};

const SIZE_CLASSES = {
  XS: 'button--xs',
  S: 'button--sm',
  M: 'button--md',
  L: 'button--lg',
};

const getButtonClass = (
  variant: Variant | undefined,
  size: keyof typeof SIZE_CLASSES,
  ...names: Array<string | false | undefined>
) => cx('button', VARIANT_CLASSES[variant ?? 'default'], SIZE_CLASSES[size], ...names);

/* -------------------------------------------------------------------------------------------------
 * Button
 * -----------------------------------------------------------------------------------------------*/

const Button = React.forwardRef<HTMLButtonElement, Base.ButtonProps>(
  (
    {
      variant = 'default',
      startIcon,
      endIcon,
      disabled = false,
      children,
      onClick,
      size = 'S',
      loading = false,
      fullWidth = false,
      type = 'button',
      className,
      ...props
    },
    ref
  ) => {
    const isDisabled = disabled || loading;
    // `tag` can turn the button into a link, which has no `type`
    const tag: React.ElementType = props.tag ?? 'button';

    return (
      <Base.Flex
        ref={ref}
        data-slot="button"
        aria-disabled={isDisabled}
        disabled={isDisabled}
        tag="button"
        inline
        gap={2}
        justifyContent="center"
        type={tag === 'button' || tag === 'input' ? type : undefined}
        width={fullWidth ? '100%' : undefined}
        {...props}
        onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
          if (!isDisabled) {
            onClick?.(event);
          }
        }}
        className={getButtonClass(variant, size, fullWidth && 'button--full-width', className)}
      >
        {(startIcon || loading) && (
          <Base.Flex tag="span" aria-hidden>
            {loading ? <Spinner size="sm" color="current" /> : startIcon}
          </Base.Flex>
        )}
        <Base.Typography variant={size === 'S' ? 'pi' : undefined} fontWeight="semiBold">
          {children}
        </Base.Typography>
        {endIcon && (
          <Base.Flex tag="span" aria-hidden>
            {endIcon}
          </Base.Flex>
        )}
      </Base.Flex>
    );
  }
) as unknown as typeof Base.Button;

/* -------------------------------------------------------------------------------------------------
 * LinkButton
 * -----------------------------------------------------------------------------------------------*/

const LinkButton = React.forwardRef<HTMLAnchorElement, Base.LinkButtonProps>(
  ({ disabled, ...props }, ref) => {
    const LinkAsButton = Button as React.ElementType;

    return (
      <LinkAsButton
        ref={ref}
        tag={Base.BaseLink}
        tabIndex={disabled ? -1 : undefined}
        disabled={disabled}
        style={{ textDecoration: 'none' }}
        {...props}
      />
    );
  }
) as unknown as typeof Base.LinkButton;

/* -------------------------------------------------------------------------------------------------
 * IconButton
 * -----------------------------------------------------------------------------------------------*/

const IconButton = React.forwardRef<HTMLButtonElement, Base.IconButtonProps>(
  (
    {
      label,
      children,
      disabled = false,
      onClick,
      size = 'S',
      variant = 'tertiary',
      withTooltip = true,
      type = 'button',
      className,
      ...props
    },
    ref
  ) => {
    const button = (
      <Base.Flex
        data-slot="button"
        aria-disabled={disabled}
        tag="button"
        inline
        justifyContent="center"
        type={type}
        {...props}
        ref={ref}
        onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
          if (!disabled) {
            onClick?.(event);
          }
        }}
        className={getButtonClass(variant, size, 'button--icon-only', className)}
      >
        <Base.AccessibleIcon label={label as string}>
          {children as React.ReactElement}
        </Base.AccessibleIcon>
      </Base.Flex>
    );

    return withTooltip ? <Tooltip label={label}>{button}</Tooltip> : button;
  }
) as unknown as typeof Base.IconButton;

const IconButtonGroup = React.forwardRef<HTMLDivElement, Base.FlexProps>(
  ({ className, ...props }, ref) => (
    <Base.Flex ref={ref} {...props} className={cx('button-group', className)} />
  )
) as unknown as typeof Base.IconButtonGroup;

export { Button, IconButton, IconButtonGroup, LinkButton };
