import * as React from 'react';

import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import * as Base from '@strapi/design-system-base';
import { styled } from 'styled-components';

import { cx } from '../utils';

/** Whether the browser shows a focus ring. Without support for the selector, it counts as shown. */
const isFocusVisible = (element: HTMLElement) => {
  try {
    return element.matches(':focus-visible');
  } catch {
    return true;
  }
};

const Tooltip = React.forwardRef<HTMLDivElement, Base.TooltipProps>(
  (
    {
      children,
      description,
      label,
      defaultOpen,
      open,
      onOpenChange,
      delayDuration = 500,
      disableHoverableContent,
      className,
      ...props
    },
    ref
  ) => {
    if (!label && !description) {
      return children;
    }

    return (
      <TooltipPrimitive.Root
        defaultOpen={defaultOpen}
        open={open}
        onOpenChange={onOpenChange}
        delayDuration={delayDuration}
        disableHoverableContent={disableHoverableContent}
      >
        <TooltipPrimitive.Trigger
          asChild
          onFocus={(event) => {
            // A dialog moves focus to its first button when it opens, which should not show a tooltip
            if (!isFocusVisible(event.target)) {
              event.preventDefault();
            }
          }}
        >
          {children}
        </TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipContent
            ref={ref}
            sideOffset={8}
            {...props}
            className={cx('overlay-tooltip', className)}
          >
            <Base.Typography variant="pi">{label || description}</Base.Typography>
          </TooltipContent>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    );
  }
);

const TooltipContent = styled(TooltipPrimitive.Content)`
  z-index: ${({ theme }) => theme.zIndices.tooltip};
  transform-origin: var(--radix-tooltip-content-transform-origin);
`;

export { Tooltip };
