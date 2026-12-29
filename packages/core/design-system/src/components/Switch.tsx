import * as React from 'react';

import * as SwitchPrimitive from '@radix-ui/react-switch';
import * as Base from '@strapi/design-system-base';

import { cx } from '../utils';

const Switch = React.forwardRef<HTMLButtonElement, Base.SwitchProps>(
  (
    {
      visibleLabels,
      onLabel = 'On',
      offLabel = 'Off',
      onCheckedChange,
      checked: checkedProp,
      defaultChecked,
      disabled,
      className,
      ...props
    },
    ref
  ) => {
    const [checked, setChecked] = Base.useControllableState<boolean>({
      prop: checkedProp,
      defaultProp: defaultChecked,
    });

    return (
      <Base.Flex gap={3}>
        <SwitchPrimitive.Root
          ref={ref}
          checked={checked}
          disabled={disabled}
          onCheckedChange={Base.composeEventHandlers(
            onCheckedChange as unknown as React.EventHandler<React.SyntheticEvent> | undefined,
            (value) => setChecked(value as unknown as boolean)
          )}
          {...props}
          className={cx('switch switch--md', className)}
        >
          <span className="switch__control">
            <SwitchPrimitive.Thumb className="switch__thumb" />
          </span>
        </SwitchPrimitive.Root>
        {visibleLabels ? (
          <Base.Typography
            aria-hidden
            data-disabled={disabled}
            data-state={checked ? 'checked' : 'unchecked'}
            textColor={disabled ? 'neutral500' : checked ? 'primary600' : 'neutral600'}
          >
            {checked ? onLabel : offLabel}
          </Base.Typography>
        ) : null}
      </Base.Flex>
    );
  }
);

export { Switch };
