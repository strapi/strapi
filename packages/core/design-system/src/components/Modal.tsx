import * as React from 'react';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as Base from '@strapi/design-system-base';
import { Cross } from '@strapi/icons';
import { styled } from 'styled-components';

import { cx } from '../utils';

import { IconButton } from './Button';

const { Body, Close, Root, Title, Trigger } = Base.Modal;

const Content = React.forwardRef<HTMLDivElement, Base.Modal.ContentProps>(
  ({ className, ...props }, ref) => (
    <DialogPrimitive.Portal>
      <Overlay className="modal-backdrop">
        <Panel ref={ref} {...props} className={cx('modal-panel', className)} />
      </Overlay>
    </DialogPrimitive.Portal>
  )
);

const Overlay = styled(DialogPrimitive.Overlay)`
  z-index: ${({ theme }) => theme.zIndices.overlay};
`;

const Panel = styled(DialogPrimitive.Content)`
  max-width: 83rem;
  max-height: 90vh;
  height: auto;
  width: calc(100% - ${({ theme }) => theme.spaces[8]});
  z-index: ${({ theme }) => theme.zIndices.modal};

  ${({ theme }) => theme.breakpoints.medium} {
    width: calc(100% - ${({ theme }) => theme.spaces[9]});
  }

  > form {
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
`;

const Header = React.forwardRef<HTMLDivElement, Base.Modal.HeaderProps>(
  ({ children, closeLabel = 'Close modal', ...props }, ref) => (
    <HeaderRow
      ref={ref}
      paddingTop={5}
      paddingBottom={4}
      paddingLeft={6}
      paddingRight={5}
      justifyContent="space-between"
      {...props}
      tag="header"
    >
      {children}
      <Close>
        <IconButton withTooltip={false} label={closeLabel} variant="ghost">
          <Cross />
        </IconButton>
      </Close>
    </HeaderRow>
  )
);

const HeaderRow = styled(Base.Flex)`
  border-bottom: solid 1px ${({ theme }) => theme.colors.neutral150};
` as unknown as typeof Base.Flex;

const Footer = React.forwardRef<HTMLDivElement, Base.Modal.FooterProps>((props, ref) => (
  <FooterRow
    ref={ref}
    padding={4}
    paddingLeft={6}
    paddingRight={6}
    justifyContent="space-between"
    {...props}
    tag="footer"
  />
));

const FooterRow = styled(Base.Flex)`
  border-top: solid 1px ${({ theme }) => theme.colors.neutral150};
  flex: 1;
` as unknown as typeof Base.Flex;

export { Body, Close, Content, Footer, Header, Root, Title, Trigger };
export type Props = Base.Modal.Props;
export type TriggerElement = Base.Modal.TriggerElement;
export type TriggerProps = Base.Modal.TriggerProps;
export type CloseElement = Base.Modal.CloseElement;
export type CloseProps = Base.Modal.CloseProps;
export type ContentElement = Base.Modal.ContentElement;
export type ContentProps = Base.Modal.ContentProps;
export type HeaderElement = Base.Modal.HeaderElement;
export type HeaderProps = Base.Modal.HeaderProps;
export type TitleElement = Base.Modal.TitleElement;
export type TitleProps = Base.Modal.TitleProps;
export type BodyElement = Base.Modal.BodyElement;
export type BodyProps = Base.Modal.BodyProps;
export type FooterElement = Base.Modal.FooterElement;
export type FooterProps = Base.Modal.FooterProps;
