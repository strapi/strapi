import { render, screen, waitFor } from '@tests/utils';

import { FilterMenu } from '../components/FilterMenu';

import type { ListFilter, ListFilters } from '../hooks/useListFilters';

const mockTrackUsage = jest.fn();

jest.mock('../../../hooks/useTracking', () => ({
  ...jest.requireActual('../../../hooks/useTracking'),
  useTracking: () => ({ trackUsage: mockTrackUsage }),
}));

const makeListFilters = (
  filters: ListFilter[] = [],
  overrides: Partial<ListFilters> = {}
): ListFilters => ({
  filters,
  serialized: '',
  addFilter: jest.fn(),
  updateFilter: jest.fn(),
  removeFilter: jest.fn(),
  clearFilters: jest.fn(),
  ...overrides,
});

describe('FilterMenu', () => {
  beforeEach(() => {
    mockTrackUsage.mockClear();
  });

  it('shows the three field submenus (file size stays out)', async () => {
    const { user } = render(<FilterMenu listFilters={makeListFilters()} />);

    await user.click(screen.getByRole('button', { name: 'Filter' }));

    expect(screen.getByText('Type')).toBeInTheDocument();
    expect(screen.getByText('Creation date')).toBeInTheDocument();
    expect(screen.getByText('Last modified')).toBeInTheDocument();
    expect(screen.queryByText('File size')).not.toBeInTheDocument();
  });

  it('shows the applied-filter count on the trigger', () => {
    render(
      <FilterMenu
        listFilters={makeListFilters([
          { kind: 'type', condition: 'is', values: ['picture'] },
          {
            kind: 'date',
            field: 'createdAt',
            mode: 'preset',
            condition: 'withinLast',
            preset: '1week',
          },
        ])}
      />
    );

    expect(screen.getByRole('button', { name: /Filter/ })).toHaveTextContent('2');
  });

  it('adds a type badge when checking a first value', async () => {
    const listFilters = makeListFilters();
    const { user } = render(<FilterMenu listFilters={listFilters} />);

    await user.click(screen.getByRole('button', { name: 'Filter' }));
    await user.click(screen.getByText('Type'));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Picture' }));

    expect(listFilters.addFilter).toHaveBeenCalledWith({
      kind: 'type',
      condition: 'is',
      values: ['picture'],
    });
  });

  it('accumulates further checked values into the existing type badge', async () => {
    const existing: ListFilter = { kind: 'type', condition: 'is', values: ['picture'] };
    const listFilters = makeListFilters([existing]);
    const { user } = render(<FilterMenu listFilters={listFilters} />);

    await user.click(screen.getByRole('button', { name: /Filter/ }));
    await user.click(screen.getByText('Type'));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Audio' }));

    expect(listFilters.updateFilter).toHaveBeenCalledWith(0, {
      kind: 'type',
      condition: 'is',
      values: ['picture', 'audio'],
    });
  });

  it('removes the type badge when the last value is unchecked', async () => {
    const existing: ListFilter = { kind: 'type', condition: 'is', values: ['picture'] };
    const listFilters = makeListFilters([existing]);
    const { user } = render(<FilterMenu listFilters={listFilters} />);

    await user.click(screen.getByRole('button', { name: /Filter/ }));
    await user.click(screen.getByText('Type'));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Picture' }));

    // A type filter with no values is not a state — the badge goes away
    // instead of writing a malformed `type:is:` to the URL.
    expect(listFilters.removeFilter).toHaveBeenCalledWith(0);
    expect(listFilters.updateFilter).not.toHaveBeenCalled();
  });

  it('adds a withinLast preset badge from the Creation date submenu', async () => {
    const listFilters = makeListFilters();
    const { user } = render(<FilterMenu listFilters={listFilters} />);

    await user.click(screen.getByRole('button', { name: 'Filter' }));
    await user.click(screen.getByText('Creation date'));
    await user.click(await screen.findByRole('menuitemradio', { name: '1 week ago' }));

    expect(listFilters.addFilter).toHaveBeenCalledWith({
      kind: 'date',
      field: 'createdAt',
      mode: 'preset',
      condition: 'withinLast',
      preset: '1week',
    });
  });

  it('replaces the field preset badge in place instead of adding another (single-select)', async () => {
    const listFilters = makeListFilters([
      {
        kind: 'date',
        field: 'createdAt',
        mode: 'preset',
        condition: 'withinLast',
        preset: '1week',
      },
    ]);
    const { user } = render(<FilterMenu listFilters={listFilters} />);

    await user.click(screen.getByRole('button', { name: /Filter/ }));
    await user.click(screen.getByText('Creation date'));
    await user.click(await screen.findByRole('menuitemradio', { name: '3 days ago' }));

    expect(listFilters.addFilter).not.toHaveBeenCalled();
    expect(listFilters.updateFilter).toHaveBeenCalledWith(0, {
      kind: 'date',
      field: 'createdAt',
      mode: 'preset',
      condition: 'withinLast',
      preset: '3days',
    });
  });

  // A date field holds exactly one value, so the pick is complete and the menu
  // closes on it. Type is a set, so it has to stay open — both directions are
  // asserted because either one silently regressing is a UX bug.
  it('closes the menu after picking a date preset', async () => {
    const { user } = render(<FilterMenu listFilters={makeListFilters()} />);

    await user.click(screen.getByRole('button', { name: 'Filter' }));
    await user.click(screen.getByText('Creation date'));
    await user.click(await screen.findByRole('menuitemradio', { name: '1 week ago' }));

    await waitFor(() =>
      expect(screen.queryByRole('menuitemradio', { name: '1 week ago' })).not.toBeInTheDocument()
    );
  });

  it('keeps the menu open after checking a type, so more can be picked', async () => {
    const { user } = render(<FilterMenu listFilters={makeListFilters()} />);

    await user.click(screen.getByRole('button', { name: 'Filter' }));
    await user.click(screen.getByText('Type'));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Picture' }));

    expect(screen.getByRole('menuitemcheckbox', { name: 'Video' })).toBeInTheDocument();
  });

  it('offers the date range only under Creation date', async () => {
    const { user } = render(<FilterMenu listFilters={makeListFilters()} />);

    await user.click(screen.getByRole('button', { name: 'Filter' }));
    await user.click(screen.getByText('Last modified'));

    expect(await screen.findByRole('menuitemradio', { name: '1 year ago' })).toBeInTheDocument();
    expect(screen.queryByText('Select date range')).not.toBeInTheDocument();
  });

  describe('asset usage filter', () => {
    const originalFuture = window.strapi.future;

    beforeEach(() => {
      window.strapi.future = { isEnabled: () => true };
    });

    afterEach(() => {
      window.strapi.future = originalFuture;
    });

    it('is hidden while the future flag is off', async () => {
      window.strapi.future = originalFuture;
      const { user } = render(<FilterMenu listFilters={makeListFilters()} />);

      await user.click(screen.getByRole('button', { name: 'Filter' }));

      expect(screen.getByText('Type')).toBeInTheDocument();
      expect(screen.queryByText('Usage status')).not.toBeInTheDocument();
    });

    it('is the first field of the menu', async () => {
      const { user } = render(<FilterMenu listFilters={makeListFilters()} />);

      await user.click(screen.getByRole('button', { name: 'Filter' }));

      const fields = screen.getAllByRole('menuitem').map((item) => item.textContent);
      expect(fields[0]).toBe('Usage status');
    });

    it.each([
      ['Used', 'inUse', 'used'],
      ['Unused', 'notInUse', 'unused'],
    ] as const)('adds an "is %s" badge and tracks it', async (label, value, tracked) => {
      const listFilters = makeListFilters();
      const { user } = render(<FilterMenu listFilters={listFilters} />);

      await user.click(screen.getByRole('button', { name: 'Filter' }));
      await user.click(screen.getByText('Usage status'));
      await user.click(await screen.findByRole('menuitemradio', { name: label }));

      expect(listFilters.addFilter).toHaveBeenCalledWith({ kind: 'usage', condition: 'is', value });
      expect(mockTrackUsage).toHaveBeenCalledWith('didFilterMediaLibraryElements', {
        location: 'upload',
        filter: 'usage',
        value: tracked,
      });
      await waitFor(() =>
        expect(screen.queryByRole('menuitemradio', { name: label })).not.toBeInTheDocument()
      );
    });

    it('changes the value of the existing badge instead of adding one, keeping its condition', async () => {
      const listFilters = makeListFilters([{ kind: 'usage', condition: 'isNot', value: 'inUse' }]);
      const { user } = render(<FilterMenu listFilters={listFilters} />);

      await user.click(screen.getByRole('button', { name: /Filter/ }));
      await user.click(screen.getByText('Usage status'));

      expect(await screen.findByRole('menuitemradio', { name: 'Used' })).toBeChecked();

      await user.click(screen.getByRole('menuitemradio', { name: 'Unused' }));

      expect(listFilters.addFilter).not.toHaveBeenCalled();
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

    it('does nothing when the current value is picked again', async () => {
      const listFilters = makeListFilters([{ kind: 'usage', condition: 'is', value: 'inUse' }]);
      const { user } = render(<FilterMenu listFilters={listFilters} />);

      await user.click(screen.getByRole('button', { name: /Filter/ }));
      await user.click(screen.getByText('Usage status'));
      await user.click(await screen.findByRole('menuitemradio', { name: 'Used' }));

      expect(listFilters.addFilter).not.toHaveBeenCalled();
      expect(listFilters.updateFilter).not.toHaveBeenCalled();
      expect(mockTrackUsage).not.toHaveBeenCalled();
    });
  });

  describe('tracking', () => {
    it('fires didFilterMediaLibraryElements with the type facet when checking a Type value', async () => {
      const { user } = render(<FilterMenu listFilters={makeListFilters()} />);

      await user.click(screen.getByRole('button', { name: 'Filter' }));
      await user.click(screen.getByText('Type'));
      await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Picture' }));

      expect(mockTrackUsage).toHaveBeenCalledWith('didFilterMediaLibraryElements', {
        location: 'upload',
        filter: 'type',
      });
    });

    it('fires didFilterMediaLibraryElements with the createdAt facet when picking a Creation date preset', async () => {
      const { user } = render(<FilterMenu listFilters={makeListFilters()} />);

      await user.click(screen.getByRole('button', { name: 'Filter' }));
      await user.click(screen.getByText('Creation date'));
      await user.click(await screen.findByRole('menuitemradio', { name: '1 week ago' }));

      expect(mockTrackUsage).toHaveBeenCalledWith('didFilterMediaLibraryElements', {
        location: 'upload',
        filter: 'createdAt',
      });
    });

    it('does not fire when unchecking an already-checked Type value', async () => {
      const existing: ListFilter = { kind: 'type', condition: 'is', values: ['picture'] };
      const { user } = render(<FilterMenu listFilters={makeListFilters([existing])} />);

      await user.click(screen.getByRole('button', { name: /Filter/ }));
      await user.click(screen.getByText('Type'));
      await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Picture' }));

      expect(mockTrackUsage).not.toHaveBeenCalled();
    });
  });
});
