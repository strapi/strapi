import * as React from 'react';

import * as RadioGroup from '@radix-ui/react-radio-group';
import * as Base from '@strapi/design-system-base';

import { cx } from '../utils';

const { Group } = Base.Radio;

const Item = React.forwardRef<HTMLButtonElement, Base.Radio.ItemProps>(
  ({ children, id, className, ...props }, ref) => {
    const radioId = Base.useId(id);

    return (
      <Base.Flex gap={2}>
        <RadioGroup.Item id={radioId} ref={ref} {...props} className={cx('radio', className)}>
          <span className="radio__control">
            <span className="radio__indicator" aria-hidden />
          </span>
        </RadioGroup.Item>
        <Base.Typography tag="label" htmlFor={radioId}>
          {children}
        </Base.Typography>
      </Base.Flex>
    );
  }
);

export { Group, Item };
export type GroupElement = Base.Radio.GroupElement;
export type GroupProps = Base.Radio.GroupProps;
export type ItemElement = Base.Radio.ItemElement;
export type ItemProps = Base.Radio.ItemProps;
