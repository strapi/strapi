import { useState } from 'react';

import { within } from '@testing-library/react';
import { render, screen } from '@tests/utils';

import { FilterBadges } from '../components/FilterBadges';

import type { ListFilter, ListFilters } from '../hooks/useListFilters';

const mockTrackUsage = jest.fn();

jest.mock('../../../hooks/useTracking', () => ({
  ...jest.requireActual('../../../hooks/useTracking'),
  useTracking: () => ({ trackUsage: mockTrackUsage }),
}));

const RICH_TEXT_NOTE =
  "Rich text isn't checked yet, so assets used only in rich text count as unused.";

const makeListFilters = (filters: ListFilter[]): ListFilters => ({
  filters,
  serialized: '',
  addFilter: jest.fn(),
  updateFilter: jest.fn(),
  removeFilter: jest.fn(),
  clearFilters: jest.fn(),
});

describe('FilterBadges', () => {
  it('renders nothing without filters', () => {
    render(<FilterBadges listFilters={makeListFilters([])} />);

    expect(screen.queryByTestId('filter-badges')).not.toBeInTheDocument();
  });

  it('renders one badge per filter with field, condition and value segments', () => {
    render(
      <FilterBadges
        listFilters={makeListFilters([
          { kind: 'type', condition: 'isNot', values: ['picture'] },
          {
            kind: 'date',
            field: 'updatedAt',
            mode: 'preset',
            condition: 'withinLast',
            preset: '1week',
          },
        ])}
      />
    );

    const badges = screen.getAllByTestId('filter-badge');
    expect(badges).toHaveLength(2);
    expect(badges[0]).toHaveTextContent('Type');
    expect(badges[0]).toHaveTextContent('is not');
    expect(badges[0]).toHaveTextContent('Picture');
    expect(badges[1]).toHaveTextContent('Last modified');
    expect(badges[1]).toHaveTextContent('within the last');
    expect(badges[1]).toHaveTextContent('1 week ago');
  });

  it('lists several type values separated by commas', () => {
    render(
      <FilterBadges
        listFilters={makeListFilters([
          { kind: 'type', condition: 'is', values: ['picture', 'audio'] },
        ])}
      />
    );

    expect(screen.getByTestId('filter-badge')).toHaveTextContent('Picture, Audio');
  });

  it('edits the condition through the segment popover', async () => {
    const listFilters = makeListFilters([{ kind: 'type', condition: 'is', values: ['picture'] }]);
    const { user } = render(<FilterBadges listFilters={listFilters} />);

    await user.click(screen.getByRole('button', { name: 'is' }));
    await user.click(await screen.findByRole('button', { name: 'is not' }));

    expect(listFilters.updateFilter).toHaveBeenCalledWith(0, {
      kind: 'type',
      condition: 'isNot',
      values: ['picture'],
    });
  });

  it('switches the preset through the value popover', async () => {
    const filter: ListFilter = {
      kind: 'date',
      field: 'createdAt',
      mode: 'preset',
      condition: 'withinLast',
      preset: '1week',
    };
    const listFilters = makeListFilters([filter]);
    const { user } = render(<FilterBadges listFilters={listFilters} />);

    await user.click(screen.getByRole('button', { name: '1 week ago' }));
    await user.click(await screen.findByRole('button', { name: '3 months ago' }));

    expect(listFilters.updateFilter).toHaveBeenCalledWith(0, { ...filter, preset: '3months' });
  });

  it('keeps at least one type value checked in the value popover', async () => {
    const listFilters = makeListFilters([{ kind: 'type', condition: 'is', values: ['picture'] }]);
    const { user } = render(<FilterBadges listFilters={listFilters} />);

    await user.click(screen.getByRole('button', { name: 'Picture' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Picture' }));

    expect(listFilters.updateFilter).not.toHaveBeenCalled();
  });

  it('removes a badge via its remove button', async () => {
    const listFilters = makeListFilters([{ kind: 'type', condition: 'is', values: ['picture'] }]);
    const { user } = render(<FilterBadges listFilters={listFilters} />);

    await user.click(screen.getByRole('button', { name: 'Remove Type filter' }));

    expect(listFilters.removeFilter).toHaveBeenCalledWith(0);
  });

  it('keeps the remaining badge instance when an earlier badge is removed', async () => {
    const StatefulBadges = () => {
      const [filters, setFilters] = useState<ListFilter[]>([
        { kind: 'type', condition: 'is', values: ['picture'] },
        {
          kind: 'date',
          field: 'createdAt',
          mode: 'range',
          condition: 'is',
          from: '2024-01-01',
          to: '2024-04-07',
        },
      ]);

      return (
        <FilterBadges
          listFilters={{
            ...makeListFilters(filters),
            removeFilter: (index) => {
              setFilters((current) => current.filter((_, currentIndex) => currentIndex !== index));
            },
          }}
        />
      );
    };
    const { user } = render(<StatefulBadges />);
    const remainingBadge = screen.getAllByTestId('filter-badge')[1];

    await user.click(screen.getByRole('button', { name: 'Remove Type filter' }));

    expect(screen.getByTestId('filter-badge')).toBe(remainingBadge);
  });

  it('renders a range badge with formatted dates and edits via the calendar', async () => {
    const filter: ListFilter = {
      kind: 'date',
      field: 'createdAt',
      mode: 'range',
      condition: 'is',
      from: '2024-01-01',
      to: '2024-04-07',
    };
    const listFilters = makeListFilters([filter]);
    const { user } = render(<FilterBadges listFilters={listFilters} />);

    const badge = screen.getByTestId('filter-badge');
    expect(badge).toHaveTextContent('Creation date');
    expect(badge).toHaveTextContent(/Jan/);
    expect(badge).toHaveTextContent(/Apr/);

    await user.click(screen.getByRole('button', { name: /Jan/ }));
    expect(await screen.findByTestId('date-range-calendar')).toBeInTheDocument();
  });

  describe('asset usage badge', () => {
    beforeEach(() => {
      mockTrackUsage.mockClear();
    });

    it('reads "Usage status is Used"', () => {
      render(
        <FilterBadges
          listFilters={makeListFilters([{ kind: 'usage', condition: 'is', value: 'inUse' }])}
        />
      );

      expect(screen.getByTestId('filter-badge')).toHaveTextContent('Usage statusisUsed');
    });

    it('flips to "is not" and tracks the unused value', async () => {
      const listFilters = makeListFilters([{ kind: 'usage', condition: 'is', value: 'inUse' }]);
      const { user } = render(<FilterBadges listFilters={listFilters} />);

      await user.click(screen.getByRole('button', { name: 'is' }));
      await user.click(await screen.findByRole('button', { name: 'is not' }));

      expect(listFilters.updateFilter).toHaveBeenCalledWith(0, {
        kind: 'usage',
        condition: 'isNot',
        value: 'inUse',
      });
      expect(mockTrackUsage).toHaveBeenCalledWith('didFilterMediaLibraryElements', {
        location: 'upload',
        filter: 'usage',
        value: 'unused',
      });
    });

    it('switches the value and tracks its meaning', async () => {
      const listFilters = makeListFilters([{ kind: 'usage', condition: 'isNot', value: 'inUse' }]);
      const { user } = render(<FilterBadges listFilters={listFilters} />);

      await user.click(screen.getByRole('button', { name: 'Used' }));
      await user.click(await screen.findByRole('button', { name: 'Unused' }));

      expect(listFilters.updateFilter).toHaveBeenCalledWith(0, {
        kind: 'usage',
        condition: 'isNot',
        value: 'notInUse',
      });
      // "is not Unused" selects the assets in use.
      expect(mockTrackUsage).toHaveBeenCalledWith('didFilterMediaLibraryElements', {
        location: 'upload',
        filter: 'usage',
        value: 'used',
      });
    });

    it('does not track when the current condition is picked again', async () => {
      const listFilters = makeListFilters([{ kind: 'usage', condition: 'isNot', value: 'inUse' }]);
      const { user } = render(<FilterBadges listFilters={listFilters} />);

      await user.click(screen.getByRole('button', { name: 'is not' }));
      const popover = await screen.findByRole('dialog');
      await user.click(within(popover).getByRole('button', { name: 'is not' }));

      expect(listFilters.updateFilter).not.toHaveBeenCalled();
      expect(mockTrackUsage).not.toHaveBeenCalled();
    });

    it.each([
      ['is', 'inUse'],
      ['is', 'notInUse'],
      ['isNot', 'inUse'],
    ] as const)('shows the rich text note for %s %s', (condition, value) => {
      render(<FilterBadges listFilters={makeListFilters([{ kind: 'usage', condition, value }])} />);

      expect(screen.getByText(RICH_TEXT_NOTE)).toBeInTheDocument();
    });

    it('does not show the rich text note without an asset badge', () => {
      render(
        <FilterBadges
          listFilters={makeListFilters([{ kind: 'type', condition: 'is', values: ['picture'] }])}
        />
      );

      expect(screen.queryByText(RICH_TEXT_NOTE)).not.toBeInTheDocument();
    });
  });
});
