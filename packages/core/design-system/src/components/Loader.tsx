import * as React from 'react';

import { Spinner } from '@heroui/react/spinner';
import * as Base from '@strapi/design-system-base';

interface LoaderProps extends React.HTMLAttributes<HTMLDivElement> {
  small?: boolean;
}

const Loader = React.forwardRef<HTMLDivElement, LoaderProps>(
  ({ children, small = false, ...props }, ref) => (
    <div role="alert" aria-live="assertive" ref={ref} {...props}>
      <Base.VisuallyHidden>{children}</Base.VisuallyHidden>
      <Spinner aria-hidden color="accent" size={small ? 'md' : 'xl'} />
    </div>
  )
);

export { Loader, Spinner };
