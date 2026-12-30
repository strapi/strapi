import * as React from 'react';

import { Duration, intervalToDuration, isPast, isValid } from 'date-fns';
import { useIntl } from 'react-intl';

const EMPTY_CUSTOM_INTERVALS: NonNullable<RelativeTimeProps['customIntervals']> = [];

const intervals: Array<keyof Duration> = ['years', 'months', 'days', 'hours', 'minutes', 'seconds'];

interface CustomInterval {
  unit: keyof Duration;
  text: string;
  threshold: number;
}

/**
 * A custom interval only applies when every unit larger than its own is zero,
 * otherwise e.g. "1 month, 7 days, 0 hours" would count as less than 1 hour.
 */
const isWithinCustomInterval = (interval: Duration, { unit, threshold }: CustomInterval) => {
  const largerUnits = intervals.slice(0, Math.max(intervals.indexOf(unit), 0));

  return largerUnits.every((larger) => !interval[larger]) && (interval[unit] ?? 0) < threshold;
};

interface RelativeTimeProps extends React.ComponentPropsWithoutRef<'time'> {
  timestamp: Date;
  customIntervals?: CustomInterval[];
}

/**
 * Displays the relative time between a given timestamp and the current time.
 * You can display a custom message for given time intervals by passing an array of custom intervals.
 *
 * @example
 * ```jsx
 * <caption>Display "last hour" if the timestamp is less than an hour ago</caption>
 * <RelativeTime
 *  timestamp={new Date('2021-01-01')}
 *  customIntervals={[
 *   { unit: 'hours', threshold: 1, text: 'last hour' },
 *  ]}
 * ```
 */
const RelativeTime = React.forwardRef<HTMLTimeElement, RelativeTimeProps>(
  ({ timestamp, customIntervals = EMPTY_CUSTOM_INTERVALS, ...restProps }, forwardedRef) => {
    const { formatRelativeTime, formatDate, formatTime } = useIntl();

    // Invalid Date: intervalToDuration throws RangeError (see #27382).
    if (!isValid(timestamp)) {
      return (
        <time ref={forwardedRef} role="time" {...restProps}>
          -
        </time>
      );
    }

    /**
     * TODO: make this auto-update, like a clock.
     */
    const interval = intervalToDuration({
      start: timestamp,
      end: Date.now(),
      // see https://github.com/date-fns/date-fns/issues/2891 – No idea why it's all partial it returns it every time.
    }) as Required<Duration>;

    const unit =
      intervals.find((intervalUnit) => {
        return interval[intervalUnit] > 0 && Object.keys(interval).includes(intervalUnit);
      }) ?? 'seconds';

    const value = interval[unit] ?? 0;
    const relativeTime = isPast(timestamp) ? -value : value;

    // Display custom text if interval is less than the threshold
    const customInterval = customIntervals.find((custom) =>
      isWithinCustomInterval(interval, custom)
    );

    const displayText = customInterval
      ? customInterval.text
      : formatRelativeTime(relativeTime, unit, { numeric: 'auto' });

    return (
      <time
        ref={forwardedRef}
        dateTime={timestamp.toISOString()}
        role="time"
        title={`${formatDate(timestamp)} ${formatTime(timestamp)}`}
        {...restProps}
      >
        {displayText}
      </time>
    );
  }
);

export { RelativeTime };
export type { CustomInterval, RelativeTimeProps };
