import * as React from 'react';

import { ProgressBar as HeroProgressBar } from '@heroui/react/progress-bar';
import * as Base from '@strapi/design-system-base';

import { cx } from '../utils';

const ProgressBar = React.forwardRef<HTMLDivElement, Base.ProgressBarProps>(
  ({ size = 'M', value, max = 100, className, ...props }, ref) => {
    const percentage = Math.min(100, Math.max(0, ((value ?? 0) / max) * 100));

    return (
      <HeroProgressBar
        ref={ref}
        aria-label="Progress"
        {...(props as React.ComponentProps<typeof HeroProgressBar>)}
        value={value ?? 0}
        maxValue={max}
        size={size === 'S' ? 'sm' : 'md'}
        className={cx('progress-bar--strapi', size === 'S' && 'progress-bar--strapi-sm', className)}
      >
        <HeroProgressBar.Track>
          <HeroProgressBar.Fill style={{ width: `${percentage}%` }} />
        </HeroProgressBar.Track>
      </HeroProgressBar>
    );
  }
);

export { ProgressBar };
