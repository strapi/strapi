import * as Base from '@strapi/design-system-base';
import { CheckCircle, Cross, Information, WarningCircle } from '@strapi/icons';

import { cx } from '../utils';

const VARIANTS = {
  default: { status: 'accent', Icon: Information },
  success: { status: 'success', Icon: CheckCircle },
  warning: { status: 'warning', Icon: WarningCircle },
  danger: { status: 'danger', Icon: WarningCircle },
};

const Alert = ({
  title,
  children,
  variant = 'default',
  onClose,
  closeLabel = 'Close',
  titleAs = 'p',
  action,
  className,
  ...props
}: Base.AlertProps) => {
  const { status, Icon } = VARIANTS[variant];

  return (
    <Base.Flex
      alignItems="flex-start"
      gap={3}
      {...props}
      className={cx('alert', `alert--${status}`, className)}
    >
      <span className="alert__indicator" aria-hidden>
        <Icon />
      </span>
      <Base.Flex
        alignItems="start"
        gap={action ? 2 : 1}
        wrap="wrap"
        role={variant === 'danger' ? 'alert' : 'status'}
        width="100%"
      >
        {title && (
          <Base.Typography fontWeight="bold" textColor="neutral800" tag={titleAs}>
            {title}
          </Base.Typography>
        )}
        <Base.Typography tag="p" textColor="neutral800">
          {children}
        </Base.Typography>
        {action && <span className="alert__action">{action}</span>}
      </Base.Flex>
      {onClose && (
        <button type="button" className="alert__close" onClick={onClose}>
          <Base.AccessibleIcon label={closeLabel}>
            <Cross />
          </Base.AccessibleIcon>
        </button>
      )}
    </Base.Flex>
  );
};

export { Alert };
