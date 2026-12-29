import * as React from 'react';

import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as Base from '@strapi/design-system-base';
import { CaretDown, ChevronRight } from '@strapi/icons';
import { styled } from 'styled-components';

import { cx } from '../utils';

import { Button, IconButton } from './Button';

const { Root, SubRoot } = Base.Menu;

const Separator: React.ForwardRefExoticComponent<
  DropdownMenu.DropdownMenuSeparatorProps & React.RefAttributes<HTMLDivElement>
> = Base.Menu.Separator;

/** A plugin that bundles the original design system passes the original button. */
const isIconButton = (tag: unknown) => tag === IconButton || tag === Base.IconButton;

const Trigger = React.forwardRef<HTMLButtonElement, Base.Menu.TriggerProps>(
  (
    {
      label,
      endIcon = <CaretDown width="1.2rem" height="1.2rem" aria-hidden />,
      tag,
      icon,
      ...rest
    },
    ref
  ) => {
    const props = { ...rest, ref, type: 'button' as const };

    return (
      <DropdownMenu.Trigger asChild disabled={props.disabled}>
        {isIconButton(tag) ? (
          <IconButton variant="tertiary" {...props} label={label as string}>
            {icon}
          </IconButton>
        ) : (
          <Button endIcon={endIcon} variant="ghost" {...props} />
        )}
      </DropdownMenu.Trigger>
    );
  }
);

const Content = React.forwardRef<HTMLDivElement, Base.Menu.ContentProps>(
  (
    {
      children,
      className,
      intersectionId,
      onCloseAutoFocus,
      popoverPlacement = 'bottom-start',
      ...props
    },
    ref
  ) => {
    const [side, align] = popoverPlacement.split('-') as [
      DropdownMenu.DropdownMenuContentProps['side'],
      DropdownMenu.DropdownMenuContentProps['align'],
    ];

    return (
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={align}
          side={side}
          loop
          onCloseAutoFocus={onCloseAutoFocus}
          asChild
        >
          <Panel
            ref={ref}
            direction="column"
            maxHeight="24rem"
            padding={1}
            marginTop={1}
            marginBottom={1}
            alignItems="flex-start"
            position="relative"
            overflow="auto"
            {...props}
            className={cx('overlay-panel', className)}
          >
            {children}
            <Base.Box id={intersectionId} width="100%" height="1px" />
          </Panel>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    );
  }
);

const Panel = styled(Base.Flex)`
  scrollbar-width: none;
  z-index: ${({ theme }) => theme.zIndices.popover};
  transform-origin: var(--radix-dropdown-menu-content-transform-origin);

  &::-webkit-scrollbar {
    display: none;
  }
` as unknown as typeof Base.Flex;

const ItemIcon = ({ children }: { children: React.ReactNode }) => (
  <Base.Flex tag="span" aria-hidden color="neutral600" shrink={0}>
    {children}
  </Base.Flex>
);

/** `ItemProps` is a union over the kinds of link, which cannot be destructured as one. */
type LooseItemProps = Omit<React.HTMLAttributes<HTMLElement>, 'onSelect'> & {
  as?: React.ElementType;
  tag?: React.ElementType;
};

const Item = ({
  onSelect,
  disabled = false,
  isLink,
  startIcon,
  endIcon,
  isExternal,
  variant = 'default',
  ...rest
}: Base.Menu.ItemProps) => {
  const { as, tag, className, children, ...props } = rest as LooseItemProps;
  const isAnchor = Boolean(isLink || isExternal);
  // The original also accepts `as` and `tag`, to render the link of a router
  const element = as ?? tag ?? (isAnchor ? Base.BaseLink : 'div');

  return (
    <DropdownMenu.Item asChild onSelect={onSelect} disabled={disabled}>
      <ItemRow
        cursor="pointer"
        gap={2}
        {...props}
        {...(isExternal && element === Base.BaseLink ? { isExternal } : {})}
        tag={element}
        className={cx('menu-item', variant === 'danger' && 'menu-item--danger', className)}
      >
        {startIcon && <ItemIcon>{startIcon}</ItemIcon>}
        <Base.Typography flex="1 1 auto" textColor={variant === 'danger' ? 'danger600' : undefined}>
          {children}
        </Base.Typography>
        {endIcon && <ItemIcon>{endIcon}</ItemIcon>}
      </ItemRow>
    </DropdownMenu.Item>
  );
};

const ItemRow = styled(Base.Flex)`
  text-align: left;
  text-decoration: none;
  padding: ${({ theme }) => `${theme.spaces[1]} ${theme.spaces[3]}`};
` as unknown as React.ElementType;

const Label = React.forwardRef<HTMLSpanElement, Base.Menu.LabelProps>((props, ref) => (
  <DropdownMenu.Label asChild>
    <Base.Typography
      ref={ref}
      variant="pi"
      fontWeight="semiBold"
      textColor="neutral600"
      paddingTop={2}
      paddingBottom={1}
      paddingLeft={3}
      paddingRight={3}
      {...props}
    />
  </DropdownMenu.Label>
));

const SubTrigger = React.forwardRef<HTMLButtonElement, Base.Menu.SubTriggerProps>(
  ({ disabled = false, className, children, ...props }, ref) => (
    <DropdownMenu.SubTrigger asChild disabled={disabled}>
      <ItemRow
        ref={ref}
        tag="button"
        type="button"
        background="transparent"
        borderStyle="none"
        gap={5}
        {...props}
        className={cx('menu-item', className)}
      >
        <Base.Typography flex="1 1 auto">{children}</Base.Typography>
        <ChevronRight fill="neutral500" height="1.2rem" width="1.2rem" />
      </ItemRow>
    </DropdownMenu.SubTrigger>
  )
);

const SubContent = React.forwardRef<HTMLDivElement, Base.Menu.SubContentProps>(
  ({ className, ...props }, ref) => (
    <DropdownMenu.Portal>
      <DropdownMenu.SubContent sideOffset={8} asChild>
        <Panel
          ref={ref}
          direction="column"
          maxHeight="24rem"
          padding={1}
          alignItems="flex-start"
          overflow="auto"
          {...props}
          className={cx('overlay-panel', className)}
        />
      </DropdownMenu.SubContent>
    </DropdownMenu.Portal>
  )
);

export { Content, Item, Label, Root, Separator, SubContent, SubRoot, SubTrigger, Trigger };
export type TriggerProps = Base.Menu.TriggerProps;
export type ContentProps = Base.Menu.ContentProps;
export type ItemProps<TComponent extends React.ComponentType = typeof Base.BaseLink> =
  Base.Menu.ItemProps<TComponent>;
export type RootProps = Base.Menu.RootProps;
export type SubRootProps = Base.Menu.SubRootProps;
export type SubTriggerProps = Base.Menu.SubTriggerProps;
export type SubContentProps = Base.Menu.SubContentProps;
export type LabelProps = Base.Menu.LabelProps;
