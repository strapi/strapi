import * as React from 'react';

import { Avatar } from '@heroui/react/avatar';
import * as Base from '@strapi/design-system-base';

import { cx } from '../utils';

import { Tooltip } from './Tooltip';

type LoadingStatus = Parameters<NonNullable<Base.Avatar.ItemProps['onLoadingStatusChange']>>[0];

const Item = React.forwardRef<HTMLSpanElement, Base.Avatar.ItemProps>(
  (
    {
      onLoadingStatusChange,
      delayMs = 600,
      src,
      alt,
      crossOrigin,
      fallback,
      preview = false,
      className,
      color: _color,
      ...props
    },
    ref
  ) => {
    const [status, setStatus] = React.useState<LoadingStatus>('idle');
    const isLoaded = status === 'loaded';

    const avatar = (
      <Avatar
        ref={ref}
        size="sm"
        variant="soft"
        color="accent"
        {...props}
        className={cx('avatar--strapi', className)}
      >
        <Avatar.Image
          src={src}
          alt={alt}
          crossOrigin={crossOrigin}
          onLoadingStatusChange={(nextStatus) => {
            setStatus(nextStatus);
            onLoadingStatusChange?.(nextStatus);
          }}
        />
        {!isLoaded && <Avatar.Fallback delayMs={delayMs}>{fallback}</Avatar.Fallback>}
      </Avatar>
    );

    return preview && isLoaded ? (
      <Tooltip
        side="top"
        sideOffset={4}
        label={<img className="avatar-preview" src={src} alt={alt} crossOrigin={crossOrigin} />}
      >
        {avatar}
      </Tooltip>
    ) : (
      avatar
    );
  }
);

const Group = React.forwardRef<HTMLDivElement, Base.Avatar.GroupProps>(
  ({ className, ...props }, ref) => (
    <Base.Flex {...props} ref={ref} tag="div" className={cx('avatar-stack', className)} />
  )
);

export { Group, Item };
export type ItemElement = Base.Avatar.ItemElement;
export type ItemProps = Base.Avatar.ItemProps;
export type GroupElement = Base.Avatar.GroupElement;
export type GroupProps = Base.Avatar.GroupProps;
