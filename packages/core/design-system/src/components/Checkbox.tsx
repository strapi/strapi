import * as React from 'react';

import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import * as Base from '@strapi/design-system-base';

import { cx } from '../utils';

const CheckboxControl = React.forwardRef<HTMLButtonElement, Base.CheckboxProps>(
  ({ defaultChecked, checked: checkedProp, onCheckedChange, className, ...props }, ref) => {
    const [checked, setChecked] = Base.useControllableState<CheckboxPrimitive.CheckedState>({
      defaultProp: defaultChecked,
      prop: checkedProp,
      onChange: onCheckedChange,
    });

    return (
      <CheckboxPrimitive.Root
        ref={ref}
        checked={checked}
        onCheckedChange={setChecked}
        data-selected={checked === true || undefined}
        data-indeterminate={checked === 'indeterminate' || undefined}
        {...props}
        className={cx('checkbox', className)}
      >
        <span className="checkbox__control">
          <span className="checkbox__indicator" aria-hidden>
            {checked === 'indeterminate' ? (
              <svg
                data-slot="checkbox-default-indicator--indeterminate"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeWidth={3}
                viewBox="0 0 24 24"
              >
                <line x1="21" x2="3" y1="12" y2="12" />
              </svg>
            ) : (
              <svg
                data-slot="checkbox-default-indicator--checkmark"
                fill="none"
                stroke="currentColor"
                strokeDasharray={22}
                strokeDashoffset={checked ? 44 : 66}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                viewBox="0 0 17 18"
              >
                <polyline points="1 9 7 14 15 4" />
              </svg>
            )}
          </span>
        </span>
      </CheckboxPrimitive.Root>
    );
  }
);

const Checkbox = React.forwardRef<HTMLButtonElement, Base.CheckboxProps>(
  ({ children, ...props }, ref) => {
    const id = Base.useId(props.id);

    return children ? (
      <Base.Flex gap={2}>
        <CheckboxControl id={id} ref={ref} {...props} />
        <Base.Typography tag="label" textColor="neutral800" htmlFor={id}>
          {children}
        </Base.Typography>
      </Base.Flex>
    ) : (
      <CheckboxControl ref={ref} {...props} />
    );
  }
);

export { Checkbox };
