import * as Base from '@strapi/design-system-base';

import { cx } from '../utils';

/* -------------------------------------------------------------------------------------------------
 * Badge
 * -----------------------------------------------------------------------------------------------*/

const Badge = ({
  active = false,
  size = 'M',
  textColor = 'neutral600',
  backgroundColor = 'neutral150',
  variant,
  children,
  className,
  ...props
}: Base.BadgeProps) => {
  const background = active ? 'primary100' : variant ? `${variant}100` : backgroundColor;
  const color = active ? 'primary600' : variant ? `${variant}700` : textColor;

  return (
    <Base.Flex
      inline
      justifyContent="center"
      background={background as Base.BadgeProps['background']}
      color={color as Base.BadgeProps['color']}
      {...props}
      className={cx('chip', size === 'S' ? 'chip--sm' : 'chip--md', className)}
    >
      <span className="chip__label">{children}</span>
    </Base.Flex>
  );
};

/* -------------------------------------------------------------------------------------------------
 * Status
 * -----------------------------------------------------------------------------------------------*/

const STATUS_CLASSES = { XS: 'chip--sm', S: 'chip--md', M: 'chip--lg' };

const Status = ({
  variant = 'primary',
  size = 'M',
  children,
  className,
  ...props
}: Base.StatusProps) => (
  <Base.Box
    color={`${variant}700`}
    background={`${variant}100`}
    {...props}
    className={cx('chip', STATUS_CLASSES[size], className)}
  >
    {children}
  </Base.Box>
);

/* -------------------------------------------------------------------------------------------------
 * Tag
 * -----------------------------------------------------------------------------------------------*/

const Tag = ({
  children,
  icon,
  label,
  disabled = false,
  onClick,
  className,
  ...props
}: Base.TagProps) => (
  <Base.Flex
    inline
    gap={1}
    background={disabled ? 'neutral200' : 'primary100'}
    color={disabled ? 'neutral700' : 'primary700'}
    {...props}
    className={cx('chip chip--lg', className)}
  >
    <span className="chip__label">{children}</span>
    <button
      type="button"
      disabled={disabled}
      aria-disabled={disabled}
      aria-label={label}
      className="chip__action"
      onClick={(event) => {
        if (!disabled) {
          onClick?.(event);
        }
      }}
    >
      {icon}
    </button>
  </Base.Flex>
);

export { Badge, Status, Tag };
