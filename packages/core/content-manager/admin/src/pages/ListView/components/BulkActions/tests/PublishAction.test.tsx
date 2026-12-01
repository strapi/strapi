import * as React from 'react';

import { Modal } from '@strapi/design-system';
import { within } from '@testing-library/react';
import { render, screen, waitFor } from '@tests/utils';

import { HOOKS } from '../../../../../constants/hooks';
import { BulkPublishTableRoot, SelectedEntriesModalContent } from '../PublishAction';

import type {
  InjectableBulkPublishHeader,
  InjectBulkPublishColumnsArgs,
} from '../../../../../constants/hooks';
import type { Document } from '../../../../../hooks/useDocument';
import type { UID } from '@strapi/types';

type Waterfall = (args: InjectBulkPublishColumnsArgs) => unknown;

let mockHooks: Record<string, Waterfall[]> = {};
let mockMainField = 'title';
let mockValidationDocuments: Document[] = [];
const mockPublishMany = jest.fn();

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
  useDocLayout: () => ({ list: { settings: { mainField: mockMainField } } }),
}));

jest.mock('../../../../../hooks/useContentTypeSchema', () => ({
  useContentTypeSchema: () => ({
    schema: {
      uid: 'api::article.article',
      attributes: { title: { type: 'string', required: true } },
      options: { draftAndPublish: true },
    },
    components: {},
  }),
}));

jest.mock('../../../../../hooks/useDocumentActions', () => ({
  useDocumentActions: () => ({ publishMany: mockPublishMany, isLoading: false }),
}));

// The real dialog reads the model from the URL
jest.mock('../ConfirmBulkActionDialog', () => ({
  ConfirmDialogPublishAll: ({ isOpen, onConfirm }: { isOpen: boolean; onConfirm: () => void }) =>
    isOpen ? <button onClick={onConfirm}>Confirm publish</button> : null,
}));

jest.mock('../../../../../services/documents', () => ({
  useGetDocumentsForValidationQuery: () => ({
    data: mockValidationDocuments,
    isLoading: false,
    isFetching: false,
    refetch: jest.fn(),
  }),
  usePublishManyDocumentsMutation: () => [jest.fn(), { isLoading: false }],
}));

const MODEL: UID.ContentType = 'api::article.article';

/** The list view rows: they carry a field only the list response has */
const LIST_ROWS = [
  { id: 1, documentId: 'doc-a', title: 'Article A', status: 'draft', fromList: true },
  { id: 2, documentId: 'doc-b', title: 'Article B', status: 'draft', fromList: true },
] as unknown as Document[];

/** The documents the modal fetches for validation */
const VALIDATION_DOCUMENTS = [
  { id: 1, documentId: 'doc-a', title: 'Article A', status: 'draft' },
  { id: 2, documentId: 'doc-b', title: 'Article B', status: 'draft' },
] as unknown as Document[];

const spaceHeader: InjectableBulkPublishHeader = {
  name: 'space',
  label: { id: 'spaces.column', defaultMessage: 'Space' },
  cellFormatter: (row, _header, { collectionType, model }) =>
    `${row.documentId} in ${collectionType}/${model}`,
};

const TestModal = ({
  listViewSelectedEntries = LIST_ROWS,
  setListViewSelectedDocuments = jest.fn(),
}: {
  listViewSelectedEntries?: Document[];
  setListViewSelectedDocuments?: (documents: Document[]) => void;
}) => (
  <Modal.Root open>
    <Modal.Content>
      <Modal.Header>
        <Modal.Title>Publish entries</Modal.Title>
      </Modal.Header>
      <BulkPublishTableRoot documents={listViewSelectedEntries} model={MODEL}>
        <SelectedEntriesModalContent
          listViewSelectedEntries={listViewSelectedEntries}
          toggleModal={jest.fn()}
          setListViewSelectedDocuments={setListViewSelectedDocuments}
          model={MODEL}
        />
      </BulkPublishTableRoot>
    </Modal.Content>
  </Modal.Root>
);

const setup = (props: React.ComponentProps<typeof TestModal> = {}) =>
  render(<TestModal {...props} />);

// The summary above the list is a table too
const getHeaderRow = () => screen.getByRole('row', { name: /documentId/ });

const getHeaderTexts = () =>
  within(getHeaderRow())
    .getAllByRole('gridcell')
    .map((cell) => cell.textContent)
    // The checkbox and edit columns have no text
    .filter(Boolean);

const getEntriesGrid = () =>
  screen.getAllByRole('grid').find((grid) => within(grid).queryByText('documentId'));

const getRow = (title: string) => screen.getByRole('row', { name: new RegExp(title) });

const addColumns =
  (...headers: unknown[]): Waterfall =>
  (args) => ({ ...args, displayedHeaders: [...args.displayedHeaders, ...headers] });

describe('Bulk publish modal | INJECT_COLUMN_IN_BULK_PUBLISH_TABLE', () => {
  beforeEach(() => {
    mockHooks = {};
    mockMainField = 'title';
    mockValidationDocuments = VALIDATION_DOCUMENTS;
    mockPublishMany.mockReset();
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
    expect(getEntriesGrid()).toHaveAttribute('aria-colcount', '6');
  });

  it('shows a plugin column where the plugin puts it, with its cell and the list meta', async () => {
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
    expect(cells[4]).toHaveTextContent(`doc-b in collection-types/${MODEL}`);
    expect(cells[5]).toHaveTextContent('Ready to publish');
    // The plugin column is counted, so the keyboard reaches every column
    expect(getEntriesGrid()).toHaveAttribute('aria-colcount', '7');
  });

  it('keeps the cells under their headers when the main field is not shown', async () => {
    mockMainField = 'id';
    mockHooks[HOOKS.INJECT_COLUMN_IN_BULK_PUBLISH_TABLE] = [addColumns(spaceHeader)];

    setup();

    await screen.findByText('doc-a');

    expect(getHeaderTexts()).toEqual(['documentId', 'status', 'Publication status', 'Space']);

    const cells = within(getRow('doc-a')).getAllByRole('gridcell');

    expect(cells[1]).toHaveTextContent('doc-a');
    expect(cells[3]).toHaveTextContent('Ready to publish');
    expect(cells[4]).toHaveTextContent('doc-a in');
  });

  it('runs the plugins in registration order', async () => {
    mockHooks[HOOKS.INJECT_COLUMN_IN_BULK_PUBLISH_TABLE] = [
      addColumns(spaceHeader),
      addColumns({ name: 'other', label: 'Other', cellFormatter: () => 'other cell' }),
    ];

    setup();

    await screen.findByText('Article A');

    expect(getHeaderTexts().slice(-2)).toEqual(['Space', 'Other']);
    expect(within(getRow('Article A')).getByText('other cell')).toBeInTheDocument();
  });

  it('lets a cell formatter call hooks while the rows change', async () => {
    const SpaceName = ({ documentId }: { documentId: string }) => <>{documentId}-space</>;

    mockHooks[HOOKS.INJECT_COLUMN_IN_BULK_PUBLISH_TABLE] = [
      addColumns({
        name: 'space',
        label: 'Space',
        cellFormatter: (row: Document) => {
          // A hook in the formatter itself: it belongs to the cell
          // eslint-disable-next-line react-hooks/rules-of-hooks -- what this test checks
          const [documentId] = React.useState(row.documentId);

          return <SpaceName documentId={documentId} />;
        },
      }),
    ];

    // The validation fetch has not returned yet
    mockValidationDocuments = [];

    const { rerender } = setup();

    expect(screen.queryByText('doc-a-space')).not.toBeInTheDocument();

    mockValidationDocuments = VALIDATION_DOCUMENTS;
    rerender(<TestModal />);

    expect(await screen.findByText('doc-a-space')).toBeInTheDocument();
    expect(screen.getByText('doc-b-space')).toBeInTheDocument();

    // Fewer rows, as after a partial publish
    mockValidationDocuments = [VALIDATION_DOCUMENTS[1]];
    rerender(<TestModal listViewSelectedEntries={[LIST_ROWS[1]]} />);

    await waitFor(() => expect(screen.queryByText('doc-a-space')).not.toBeInTheDocument());
    expect(screen.getByText('doc-b-space')).toBeInTheDocument();
  });

  describe('what a plugin returns', () => {
    let warn: jest.SpyInstance;

    beforeEach(() => {
      warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
      warn.mockRestore();
    });

    it('shows the core columns when a plugin returns no header list', async () => {
      mockHooks[HOOKS.INJECT_COLUMN_IN_BULK_PUBLISH_TABLE] = [() => undefined];

      setup();

      await screen.findByText('Article A');

      expect(getHeaderTexts()).toEqual(['documentId', 'name', 'status', 'Publication status']);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(HOOKS.INJECT_COLUMN_IN_BULK_PUBLISH_TABLE)
      );
    });

    it('drops headers without a name and keeps the first header of a name', async () => {
      mockHooks[HOOKS.INJECT_COLUMN_IN_BULK_PUBLISH_TABLE] = [
        addColumns(
          null,
          { label: 'No name' },
          { name: 'status', label: 'Second status', cellFormatter: () => 'plugin status' },
          { name: 'space', label: 'Space', cellFormatter: () => 'first' },
          { name: 'space', label: 'Space again', cellFormatter: () => 'second' }
        ),
      ];

      setup();

      await screen.findByText('Article A');

      expect(getHeaderTexts()).toEqual([
        'documentId',
        'name',
        'status',
        'Publication status',
        'Space',
      ]);

      const row = within(getRow('Article A'));

      expect(row.getByText('first')).toBeInTheDocument();
      expect(row.queryByText('second')).not.toBeInTheDocument();
      expect(row.queryByText('plugin status')).not.toBeInTheDocument();
    });

    it('shows the header name when its label is neither a string nor a message', async () => {
      mockHooks[HOOKS.INJECT_COLUMN_IN_BULK_PUBLISH_TABLE] = [
        addColumns({ name: 'space', label: { defaultMessage: 'No id' }, cellFormatter: () => 'x' }),
      ];

      setup();

      await screen.findByText('Article A');

      expect(getHeaderTexts().at(-1)).toBe('space');
    });
  });

  it('keeps the list rows selected after a partial publish', async () => {
    const setListViewSelectedDocuments = jest.fn();

    mockPublishMany.mockResolvedValue({ data: {} });
    // doc-a cannot be published
    mockValidationDocuments = [
      { ...VALIDATION_DOCUMENTS[0], title: '' },
      VALIDATION_DOCUMENTS[1],
    ] as unknown as Document[];

    const { user } = setup({ setListViewSelectedDocuments });

    await screen.findByText('Article B');

    await user.click(screen.getByRole('button', { name: 'Publish' }));
    await user.click(screen.getByRole('button', { name: 'Confirm publish' }));

    await waitFor(() => expect(setListViewSelectedDocuments).toHaveBeenCalled());

    const [selected] = setListViewSelectedDocuments.mock.calls[0];

    expect(mockPublishMany).toHaveBeenCalledWith(
      expect.objectContaining({ documentIds: ['doc-b'] })
    );
    // The list row itself, not the document fetched for validation
    expect(selected).toHaveLength(1);
    expect(selected[0]).toBe(LIST_ROWS[0]);
  });
});
