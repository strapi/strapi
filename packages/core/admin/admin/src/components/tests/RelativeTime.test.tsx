import { render, screen } from '@tests/utils';

import { RelativeTime } from '../RelativeTime';

const setDateNow = (now: number): jest.Spied<typeof Date.now> =>
  jest.spyOn(Date, 'now').mockReturnValue(now);

let spiedDateNow: ReturnType<typeof setDateNow> | undefined = undefined;

describe('RelativeTime', () => {
  afterAll(() => {
    if (spiedDateNow) {
      spiedDateNow.mockReset();
    }
  });

  it('renders with the correct attributes and text', () => {
    spiedDateNow = setDateNow(1443686400000); // 2015-10-01 08:00:00
    render(<RelativeTime timestamp={new Date('2015-10-01 07:55:00')} />);

    const timeElement = screen.getByRole('time');
    expect(timeElement).toBeInTheDocument();
    expect(timeElement).toHaveAttribute('datetime', '2015-10-01T07:55:00.000Z');
    expect(timeElement).toHaveAttribute('title', '10/1/2015 7:55 AM');
    expect(timeElement).toHaveTextContent('5 minutes ago');
  });

  it('can display the relative time for a future date', () => {
    spiedDateNow = setDateNow(1443685800000); // 2015-10-01 07:50:00
    render(<RelativeTime timestamp={new Date('2015-10-01 07:55:00')} />);

    expect(screen.getByRole('time')).toHaveTextContent('in 5 minutes');
  });

  it('can display the relative time for a past date', () => {
    spiedDateNow = setDateNow(1443686400000); // 2015-10-01 08:00:00
    render(<RelativeTime timestamp={new Date('2015-10-01 07:55:00')} />);

    expect(screen.getByRole('time')).toHaveTextContent('5 minutes ago');
  });

  it('renders "now" when the timestamp is within the same second', () => {
    const now = 1443686400000; // 2015-10-01 08:00:00
    spiedDateNow = setDateNow(now);
    render(<RelativeTime timestamp={new Date(now)} />);

    expect(screen.getByRole('time')).toHaveTextContent('now');
  });

  it('displays the custom interval text when within the threshold', () => {
    spiedDateNow = setDateNow(1443686400000); // 2015-10-01 08:00:00
    render(
      <RelativeTime
        timestamp={new Date('2015-10-01 07:35:00')}
        customIntervals={[{ unit: 'hours', threshold: 1, text: 'last hour' }]}
      />
    );

    expect(screen.getByRole('time')).toHaveTextContent('last hour');
  });

  it('ignores the custom interval when a larger unit is non-zero', () => {
    spiedDateNow = setDateNow(1443686400000); // 2015-10-01 08:00:00
    render(
      <RelativeTime
        timestamp={new Date('2015-08-24 07:35:00')}
        customIntervals={[{ unit: 'hours', threshold: 1, text: 'last hour' }]}
      />
    );

    expect(screen.getByRole('time')).toHaveTextContent('last month');
  });

  // Regression for https://github.com/strapi/strapi/issues/27382
  it('does not throw when the timestamp is an invalid Date', () => {
    render(<RelativeTime timestamp={new Date('')} />);

    expect(screen.getByRole('time')).toHaveTextContent('-');
  });
});
