import * as React from 'react';

import * as TabsPrimitive from '@radix-ui/react-tabs';
import * as Base from '@strapi/design-system-base';

import { cx } from '../utils';

type TabsContextValue = Required<Pick<Base.Tabs.Props, 'disabled' | 'variant'>> &
  Pick<Base.Tabs.Props, 'hasError'>;

const TabsContext = React.createContext<TabsContextValue | null>(null);

const useTabs = (consumer: string) => {
  const context = React.useContext(TabsContext);

  if (!context) {
    throw new Error(`\`${consumer}\` must be used within \`Tabs\``);
  }

  return context;
};

const Root = React.forwardRef<HTMLDivElement, Base.Tabs.Props>(
  ({ disabled = false, variant = 'regular', hasError, className, ...props }, ref) => {
    const context = React.useMemo(
      () => ({ disabled, variant, hasError }),
      [disabled, variant, hasError]
    );

    return (
      <TabsContext.Provider value={context}>
        <TabsPrimitive.Root ref={ref} {...props} className={cx('tabs-root', className)} />
      </TabsContext.Provider>
    );
  }
);

const List = React.forwardRef<HTMLDivElement, Base.Tabs.ListProps>(
  ({ className, ...props }, ref) => {
    const { variant } = useTabs('List');

    return (
      <TabsPrimitive.List
        ref={ref}
        {...props}
        className={cx(
          variant === 'regular' ? 'tabs__list-container tabs__list' : 'tabs__list--underline',
          className
        )}
      />
    );
  }
);

const Trigger = React.forwardRef<HTMLButtonElement, Base.Tabs.TriggerProps>(
  ({ children, disabled: disabledProp, className, ...props }, ref) => {
    const { disabled, variant, hasError } = useTabs('Trigger');

    return (
      <TabsPrimitive.Trigger
        ref={ref}
        {...props}
        disabled={disabled === true || disabled === props.value || disabledProp}
        data-invalid={hasError === props.value || undefined}
        className={cx(variant === 'regular' ? 'tabs__tab' : 'tabs__tab--underline', className)}
      >
        {children}
      </TabsPrimitive.Trigger>
    );
  }
);

const Content = React.forwardRef<HTMLDivElement, Base.Tabs.ContentProps>(
  ({ className, ...props }, ref) => {
    const { variant } = useTabs('Content');

    return (
      <TabsPrimitive.Content
        ref={ref}
        {...props}
        className={cx(variant === 'regular' && 'tabs-panel', className)}
      />
    );
  }
);

export { Content, List, Root, Trigger };
export type Element = Base.Tabs.Element;
export type Props = Base.Tabs.Props;
export type ListElement = Base.Tabs.ListElement;
export type ListProps = Base.Tabs.ListProps;
export type TriggerElement = Base.Tabs.TriggerElement;
export type TriggerProps = Base.Tabs.TriggerProps;
export type ContentElement = Base.Tabs.ContentElement;
export type ContentProps = Base.Tabs.ContentProps;
