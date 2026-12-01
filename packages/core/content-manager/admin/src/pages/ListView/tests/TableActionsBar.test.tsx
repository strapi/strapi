import { Table } from '@strapi/admin/strapi-admin';
import { render, screen } from '@tests/utils';

import { HOOKS } from '../../../constants/hooks';
import { TableActionsBar } from '../ListViewPage';

import type { MutateSelectionLabelArgs } from '../../../constants/hooks';
import type { Document } from '../../../hooks/useDocument';

type Waterfall = (args: MutateSelectionLabelArgs) => MutateSelectionLabelArgs;

let mockHooks: Record<string, Waterfall[]> = {};

jest.mock('@strapi/admin/strapi-admin', () => ({
  ...jest.requireActual('@strapi/admin/strapi-admin'),
  useStrapiApp: jest.fn((_name, selector) =>
    selector({
      // Runs the registered functions in order, as the admin does
      runHookWaterfall: (name: string, initialValue: unknown) =>
        (mockHooks[name] ?? []).reduce(
          (acc, fn) => fn(acc as MutateSelectionLabelArgs),
          initialValue
        ),
    })
  ),
}));

// Not `requireActual`: the module imports itself back through `useDocumentLayout`
jest.mock('../../../hooks/useDocument', () => ({
  useDoc: () => ({ model: 'api::article.article', collectionType: 'collection-types' }),
  useDocument: jest.fn(),
  useContentManagerContext: jest.fn(),
}));

jest.mock('../components/BulkActions/Actions', () => ({
  BulkActionsRenderer: () => null,
}));

const DOCUMENTS = [
  { id: 1, documentId: 'doc-a', status: 'draft' },
  { id: 2, documentId: 'doc-b', status: 'draft' },
] as unknown as Document[];

const setup = (selected: Document[] = DOCUMENTS) =>
  render(
    <Table.Root rows={DOCUMENTS} defaultSelectedRows={selected} headers={[]}>
      <TableActionsBar />
    </Table.Root>
  );

describe('ListView | MUTATE_SELECTION_LABEL', () => {
  beforeEach(() => {
    mockHooks = {};
  });

  it('shows the core label when no plugin registers the hook', () => {
    setup();

    expect(screen.getByText('2 rows selected')).toBeInTheDocument();
  });

  it('shows the label a plugin returns, from the selected documents and model', () => {
    const seen: Array<Omit<MutateSelectionLabelArgs, 'label'>> = [];

    mockHooks[HOOKS.MUTATE_SELECTION_LABEL] = [
      ({ label, documents, model }) => {
        seen.push({ documents, model });

        return { label: <span>{label}, in 2 spaces</span>, documents, model };
      },
    ];

    setup();

    expect(screen.getByText('2 rows selected, in 2 spaces')).toBeInTheDocument();
    expect(seen.at(-1)).toEqual({ documents: DOCUMENTS, model: 'api::article.article' });
  });

  it('gives each plugin the label of the previous one', () => {
    mockHooks[HOOKS.MUTATE_SELECTION_LABEL] = [
      (args) => ({ ...args, label: 'first' }),
      (args) => ({ ...args, label: `${args.label} then second` }),
    ];

    setup();

    expect(screen.getByText('first then second')).toBeInTheDocument();
  });

  it('shows nothing and does not run the hook when no row is selected', () => {
    const plugin = jest.fn((args: MutateSelectionLabelArgs) => ({ ...args, label: 'plugin' }));

    mockHooks[HOOKS.MUTATE_SELECTION_LABEL] = [plugin];

    setup([]);

    expect(screen.queryByText('plugin')).not.toBeInTheDocument();
    expect(plugin).not.toHaveBeenCalled();
  });

  describe('what a plugin returns', () => {
    let warn: jest.SpyInstance;

    beforeEach(() => {
      warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
      warn.mockRestore();
    });

    it.each([
      ['nothing', () => undefined],
      ['a label React cannot render', (args: MutateSelectionLabelArgs) => ({ ...args, label: {} })],
      [
        'a list with a label React cannot render',
        (args: MutateSelectionLabelArgs) => ({ ...args, label: ['ok', { not: 'a node' }] }),
      ],
    ])('shows the core label when a plugin returns %s', (_name, plugin) => {
      mockHooks[HOOKS.MUTATE_SELECTION_LABEL] = [plugin as unknown as Waterfall];

      setup();

      expect(screen.getByText('2 rows selected')).toBeInTheDocument();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(HOOKS.MUTATE_SELECTION_LABEL));
    });
  });
});
