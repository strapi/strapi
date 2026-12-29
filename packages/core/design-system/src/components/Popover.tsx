import * as React from 'react';

import * as PopoverPrimitive from '@radix-ui/react-popover';
import * as Base from '@strapi/design-system-base';
import { styled } from 'styled-components';

import { cx } from '../utils';

const { Anchor, Arrow, Root, ScrollArea, Trigger } = Base.Popover;

const Content = React.forwardRef<HTMLDivElement, Base.Popover.ContentProps>(
  ({ className, ...props }, ref) => (
    <PopoverPrimitive.Portal>
      <PopoverContent
        sideOffset={4}
        side="bottom"
        align="start"
        {...props}
        ref={ref}
        className={cx('overlay-panel', className)}
      />
    </PopoverPrimitive.Portal>
  )
);

const PopoverContent = styled(PopoverPrimitive.Content)`
  z-index: ${({ theme }) => theme.zIndices.popover};
  transform-origin: var(--radix-popover-content-transform-origin);
`;

export { Anchor, Arrow, Content, Root, ScrollArea, Trigger };
export type Props = Base.Popover.Props;
export type TriggerElement = Base.Popover.TriggerElement;
export type TriggerProps = Base.Popover.TriggerProps;
export type ContentElement = Base.Popover.ContentElement;
export type ContentProps = Base.Popover.ContentProps;
export type ScrollAreaProps = Base.Popover.ScrollAreaProps;
