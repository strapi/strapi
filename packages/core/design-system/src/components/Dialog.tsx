import * as React from 'react';

import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog';
import * as Base from '@strapi/design-system-base';
import { styled } from 'styled-components';

import { cx } from '../utils';

const { Action, Body, Cancel, Description, Root, Trigger } = Base.Dialog;

const Content = React.forwardRef<HTMLDivElement, Base.Dialog.ContentProps>(
  ({ className, ...props }, ref) => (
    <AlertDialogPrimitive.Portal>
      <Overlay className="modal-backdrop">
        <Panel ref={ref} {...props} className={cx('modal-panel', className)} />
      </Overlay>
    </AlertDialogPrimitive.Portal>
  )
);

const Overlay = styled(AlertDialogPrimitive.Overlay)`
  z-index: ${({ theme }) => theme.zIndices.overlay};
`;

const Panel = styled(AlertDialogPrimitive.Content)`
  max-width: 42rem;
  height: min-content;
  width: calc(100% - ${({ theme }) => theme.spaces[8]});
  z-index: ${({ theme }) => theme.zIndices.modal};
`;

const Header = React.forwardRef<HTMLHeadingElement, Base.Dialog.HeaderProps>(
  ({ children, ...props }, ref) => (
    <AlertDialogPrimitive.Title asChild>
      <Heading
        tag="h2"
        variant="beta"
        ref={ref}
        paddingTop={6}
        paddingLeft={6}
        paddingRight={6}
        fontWeight="bold"
        {...props}
      >
        {children}
      </Heading>
    </AlertDialogPrimitive.Title>
  )
);

const Heading = styled(Base.Typography)`
  display: flex;
  justify-content: center;
` as unknown as typeof Base.Typography;

const Footer = React.forwardRef<HTMLDivElement, Base.Dialog.FooterProps>((props, ref) => (
  <Base.Flex
    ref={ref}
    gap={2}
    padding={6}
    paddingTop={0}
    justifyContent="space-between"
    flex={1}
    {...props}
    tag="footer"
  />
));

export { Action, Body, Cancel, Content, Description, Footer, Header, Root, Trigger };
export type Props = Base.Dialog.Props;
export type TriggerElement = Base.Dialog.TriggerElement;
export type TriggerProps = Base.Dialog.TriggerProps;
export type ContentElement = Base.Dialog.ContentElement;
export type ContentProps = Base.Dialog.ContentProps;
export type HeaderElement = Base.Dialog.HeaderElement;
export type HeaderProps = Base.Dialog.HeaderProps;
export type BodyElement = Base.Dialog.BodyElement;
export type BodyProps = Base.Dialog.BodyProps;
export type DescriptionElement = Base.Dialog.DescriptionElement;
export type DescriptionProps = Base.Dialog.DescriptionProps;
export type FooterElement = Base.Dialog.FooterElement;
export type FooterProps = Base.Dialog.FooterProps;
export type CancelElement = Base.Dialog.CancelElement;
export type CancelProps = Base.Dialog.CancelProps;
export type ActionElement = Base.Dialog.ActionElement;
export type ActionProps = Base.Dialog.ActionProps;
