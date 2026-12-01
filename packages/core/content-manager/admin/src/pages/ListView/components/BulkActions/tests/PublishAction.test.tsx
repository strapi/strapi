import { Table } from '@strapi/admin/strapi-admin';
import { Modal } from '@strapi/design-system';
import { within } from '@testing-library/react';
import { render, screen } from '@tests/utils';

import { HOOKS } from '../../../../../constants/hooks';
import { SelectedEntriesModalContent } from '../PublishAction';

import type {
  InjectableBulkPublishHeader,
  InjectBulkPublishColumnsArgs,
} from '../../../../../constants/hooks';
import type { Document } from '../../../../../hooks/useDocument';

type Waterfall = (args: InjectBulkPublishColumnsArgs) => InjectBulkPublishColumnsArgs;

let mockHooks: Record<string, Waterfall[]> = {};

jest.mock('@strapi/admin/strapi-admin', () => ({
  ...jest.requireActual('@strapi/admin/strapi-admin'),
  useStrapiApp: jest.fn((_name, selector) =>
    selector({
      // Runs the registered functions in order, as the admin does
      runHookWaterfall: (name: string, initialValue: unknown) =>
        (mockHooks[name] ?? []).reduce(
          (acc, fn) => fn(acc as InjectBulkPublishColumnsArgs),
          initialValue
        ),
    })
  ),
}));

jest.mock('../../../../../hooks/useDocumentLayout', () => ({
  useDocLayout: () => ({ list: { settings: { mainField: 'title' } } }),
}));

jest.mock('../../../../../hooks/useContentTypeSchema', () => ({
  useContentTypeSchema: () => ({
    schema: {
      uid: 'api::article.article',
      attributes: { title: { type: 'string' } },
      options: { draftAndPublish: true },
    },
    components: {},
  }),
}));

jest.mock('../../../../../hooks/useDocumentActions', () => ({
  useDocumentActions: () => ({ publishMany: jest.fn(), isLoading: false }),
}));

// It reads the model from the URL, and stays closed here
jest.mock('../ConfirmBulkActionDialog', () => ({
  ConfirmDialogPublishAll: () => null,
}));

const DOCUMENTS = [
  { id: 1, documentId: 'doc-a', title: 'Article A', status: 'draft' },
  { id: 2, documentId: 'doc-b', title: 'Article B', status: 'draft' },
] as unknown as Document[];

jest.mock('../../../../../services/documents', () => ({
  useGetDocumentsForValidationQuery: () => ({
    data: DOCUMENTS,
    isLoading: false,
    isFetching: false,
    refetch: jest.fn(),
  }),
  usePublishManyDocumentsMutation: () => [jest.fn(), { isLoading: false }],
}));

const MODEL = 'api::article.article';

const spaceHeader: InjectableBulkPublishHeader = {
  name: 'space',
  label: { id: 'spaces.column', defaultMessage: 'Space' },
  cellFormatter: (row, _header, { model }) => `${row.documentId} in ${model}`,
};

const setup = () =>
  render(
    <Modal.Root open>
      <Modal.Content>
        <Modal.Header>
          <Modal.Title>Publish entries</Modal.Title>
        </Modal.Header>
        <Table.Root rows={DOCUMENTS} defaultSelectedRows={DOCUMENTS} headers={[]}>
          <SelectedEntriesModalContent
            listViewSelectedEntries={DOCUMENTS}
            toggleModal={jest.fn()}
            setListViewSelectedDocuments={jest.fn()}
            model={MODEL}
          />
        </Table.Root>
      </Modal.Content>
    </Modal.Root>
  );

const getHeaderTexts = () =>
  // The summary above the list is a table too
  within(screen.getByRole('row', { name: /documentId/ }))
    .getAllByRole('gridcell')
    .map((cell) => cell.textContent)
    // The checkbox and edit columns have no text
    .filter(Boolean);

const getRow = (title: string) => screen.getByRole('row', { name: new RegExp(title) });

describe('Bulk publish modal | INJECT_COLUMN_IN_BULK_PUBLISH_TABLE', () => {
  beforeEach(() => {
    mockHooks = {};
  });

  it('shows the core columns when no plugin registers the hook', async () => {
    setup();

    await screen.findByText('Article A');

    expect(getHeaderTexts()).toEqual(['documentId', 'name', 'status', 'Publication status']);

    const cells = within(getRow('Article A')).getAllByRole('gridcell');

    // Checkbox, documentId, main field, status, publication status, edit
    expect(cells).toHaveLength(6);
    expect(cells[1]).toHaveTextContent('doc-a');
    expect(cells[2]).toHaveTextContent('Article A');
    expect(cells[4]).toHaveTextContent('Ready to publish');
  });

  it('shows a plugin column where the plugin puts it, with its cell', async () => {
    mockHooks[HOOKS.INJECT_COLUMN_IN_BULK_PUBLISH_TABLE] = [
      ({ displayedHeaders, model }) => {
        expect(model).toBe(MODEL);

        const statusIndex = displayedHeaders.findIndex(({ name }) => name === 'status');

        return {
          model,
          displayedHeaders: [
            ...displayedHeaders.slice(0, statusIndex + 1),
            spaceHeader,
            ...displayedHeaders.slice(statusIndex + 1),
          ],
        };
      },
    ];

    setup();

    await screen.findByText('Article A');

    expect(getHeaderTexts()).toEqual([
      'documentId',
      'name',
      'status',
      'Space',
      'Publication status',
    ]);

    const cells = within(getRow('Article B')).getAllByRole('gridcell');

    // The core cells stay under their headers
    expect(cells[1]).toHaveTextContent('doc-b');
    expect(cells[4]).toHaveTextContent(`doc-b in ${MODEL}`);
    expect(cells[5]).toHaveTextContent('Ready to publish');
  });

  it('runs the plugins in registration order', async () => {
    mockHooks[HOOKS.INJECT_COLUMN_IN_BULK_PUBLISH_TABLE] = [
      (args) => ({ ...args, displayedHeaders: [...args.displayedHeaders, spaceHeader] }),
      (args) => ({
        ...args,
        displayedHeaders: [
          ...args.displayedHeaders,
          { name: 'other', label: 'Other', cellFormatter: () => 'other cell' },
        ],
      }),
    ];

    setup();

    await screen.findByText('Article A');

    expect(getHeaderTexts().slice(-2)).toEqual(['Space', 'Other']);
    expect(within(getRow('Article A')).getByText('other cell')).toBeInTheDocument();
  });
});
