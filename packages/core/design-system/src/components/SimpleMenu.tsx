import * as React from 'react';

import * as Base from '@strapi/design-system-base';
import { styled } from 'styled-components';

import * as Menu from './Menu';

const SimpleMenu = React.forwardRef<HTMLButtonElement, Base.SimpleMenuProps>(
  ({ children, onOpen, onClose, popoverPlacement, onReachEnd, ...props }, ref) => {
    const intersectionId = `intersection-${Base.useId().replace(/[^\w-]/g, '')}`;
    const [content, setContent] = React.useState<HTMLDivElement | null>(null);
    const handleReachEnd = Base.useCallbackRef(onReachEnd);

    // The content exists only while the menu is open
    React.useEffect(() => {
      const lastRow = content?.querySelector(`#${intersectionId}`);

      if (!lastRow) {
        return;
      }

      const observer = new IntersectionObserver(
        (entries) => entries.forEach((entry) => entry.isIntersecting && handleReachEnd(entry)),
        { root: content, rootMargin: '0px' }
      );
      observer.observe(lastRow);

      return () => observer.disconnect();
    }, [content, handleReachEnd, intersectionId]);

    return (
      <Menu.Root onOpenChange={(isOpen) => (isOpen ? onOpen?.() : onClose?.())}>
        <Menu.Trigger ref={ref} {...props}>
          {props.label}
        </Menu.Trigger>
        <Menu.Content
          ref={setContent}
          intersectionId={intersectionId}
          popoverPlacement={popoverPlacement}
        >
          {children}
        </Menu.Content>
      </Menu.Root>
    );
  }
);

const MenuItem = Menu.Item;

const CrumbMenu = styled(SimpleMenu)`
  padding: ${({ theme }) => `${theme.spaces[1]} ${theme.spaces[2]}`};
  height: unset;
`;

const CrumbSimpleMenu = React.forwardRef<HTMLButtonElement, Base.SimpleMenuProps>((props, ref) => (
  <CrumbMenu ref={ref} endIcon={null} size="S" {...props} />
)) as unknown as typeof Base.CrumbSimpleMenu;
CrumbSimpleMenu.displayName = 'CrumbSimpleMenu';

export { CrumbSimpleMenu, MenuItem, SimpleMenu };
