/* eslint-disable check-file/filename-naming-convention */
import { useState } from 'react';

import { render, screen } from '@strapi/admin/strapi-admin/test';
import { userEvent } from '@testing-library/user-event';

import { CTBSessionProvider } from '../../CTBSession/ctbSession';
import { useDataManager } from '../../DataManager/useDataManager';
import { createEmptyContentStructure } from '../../DataManager/utils/contentStructure';
import { useFormModalNavigation } from '../../FormModalNavigation/useFormModalNavigation';
import { ContentTypeBuilderNav } from '../ContentTypeBuilderNav';

import { mockFlatSections, mockFolderSections } from './mockData';

import type { DataManagerContextValue } from '../../DataManager/DataManagerContext';
import type { UID } from '@strapi/types';

const mockSearchOnChange = jest.fn(); // Spy function

jest.mock('../hooks/useContentTypeBuilderMenu', () => {
  return {
    useContentTypeBuilderMenu: jest.fn(() => {
      const [searchValue, setSearchValue] = useState('');

      return {
        flatSections: mockFlatSections,
        folderSections: mockFolderSections,
        search: {
          value: searchValue,
          clear: () => setSearchValue(''),
          onChange: (v: string) => {
            setSearchValue(v);
            mockSearchOnChange(v);
          },
        },
      };
    }),
  };
});

const mockUndo = jest.fn();
const mockRedo = jest.fn();
const mockDiscardAllChanges = jest.fn();
const mockDeleteFolderOnly = jest.fn();

type DataManagerMockOptions = Partial<Omit<DataManagerContextValue, 'history'>> & {
  history?: Partial<DataManagerContextValue['history']>;
};

const mockDataManager = ({
  history,
  ...overrides
}: DataManagerMockOptions = {}): DataManagerContextValue => ({
  isLoading: false,
  addAttribute() {},
  editAttribute() {},
  moveAttribute() {},
  addCustomFieldAttribute() {},
  editCustomFieldAttribute() {},
  attributeRenameMigrationMode: 'prompt-before-save',
  strictRelations: false,
  async confirmAttributeRenameMigration() {
    return true;
  },
  addCreatedComponentToDynamicZone() {},
  createComponentSchema() {},
  createSchema() {},
  changeDynamicZoneComponents() {},
  removeAttribute() {},
  deleteComponent() {},
  deleteContentType() {},
  removeComponentFromDynamicZone() {},
  sortedContentTypesList: [],
  updateComponentSchema() {},
  updateComponentUid() {},
  updateSchema() {},
  initialComponents: {},
  components: {},
  componentsGroupedByCategory: {},
  componentsThatHaveOtherComponentInTheirAttributes: [],
  initialContentTypes: {},
  contentTypes: {},
  isInDevelopmentMode: true,
  nestedComponents: [],
  reservedNames: {
    models: [],
    attributes: [],
  },
  allComponentsCategories: [],
  async saveSchema() {},
  isModified: false,
  isSaving: false,
  async applyChange() {
    return true;
  },
  contentStructure: createEmptyContentStructure(),
  createFolder() {},
  renameFolder() {},
  moveFolder() {},
  deleteFolderOnly: mockDeleteFolderOnly,
  deleteFolderAndContent() {},
  assignContentTypeToFolder() {},
  reorderFolderChildren() {},
  ...overrides,
  history: {
    canUndo: true,
    canRedo: true,
    canDiscardAll: true,
    undo: mockUndo,
    redo: mockRedo,
    discardAllChanges: mockDiscardAllChanges,
    ...history,
  },
});

jest.mock('../../DataManager/useDataManager.ts', () => {
  return {
    useDataManager: jest.fn(() => mockDataManager()),
  };
});

const mockedUseDataManager = jest.mocked(useDataManager);

jest.mock('../../FormModalNavigation/useFormModalNavigation', () => ({
  useFormModalNavigation: jest.fn(),
}));

const mockedUseFormModalNavigation = jest.mocked(useFormModalNavigation);

const mockFormModalNavigation = (
  state: Partial<ReturnType<typeof useFormModalNavigation>> = {}
): ReturnType<typeof useFormModalNavigation> =>
  ({
    isOpen: true,
    modalType: null,
    ...state,
  }) as ReturnType<typeof useFormModalNavigation>;

const App = (
  <CTBSessionProvider>
    <ContentTypeBuilderNav />
  </CTBSessionProvider>
);

describe('<ContentTypeBuilderNav />', () => {
  beforeEach(() => {
    mockUndo.mockClear();
    mockRedo.mockClear();
    mockDiscardAllChanges.mockClear();
    mockDeleteFolderOnly.mockClear();
    mockedUseDataManager.mockImplementation(() => mockDataManager({ isModified: true }));
    mockedUseFormModalNavigation.mockImplementation(() => mockFormModalNavigation());

    mockSearchOnChange.mockClear();
  });

  it('renders and matches the snapshot', () => {
    const { container } = render(App);

    // Normalize hidden DnD instructions so formatting does not create snapshot-only whitespace.
    // eslint-disable-next-line testing-library/no-container, testing-library/no-node-access
    container.querySelectorAll('[id^="DndDescribedBy"]').forEach((node) => {
      node.textContent = node.textContent?.trim() ?? '';
    });

    expect(container).toMatchSnapshot();
  });

  describe('save button', () => {
    it('should render the save button', () => {
      const { getByRole } = render(App);

      const saveButton = getByRole('button', { name: /save/i });
      expect(saveButton).toBeInTheDocument();
    });

    it('should be disabled when there are no changes', () => {
      mockedUseDataManager.mockImplementationOnce(() =>
        mockDataManager({
          isModified: false,
          history: {
            undo() {},
          },
        })
      );

      const { getByRole } = render(App);

      const saveButton = getByRole('button', { name: /save/i });
      expect(saveButton).toBeDisabled();
    });

    it.each([true, false])(
      'should be disabled when not in development mode & isModified=%s',
      (isModified) => {
        mockedUseDataManager.mockImplementation(() =>
          mockDataManager({
            isModified,
            history: {
              undo() {},
            },
            isInDevelopmentMode: false,
          })
        );

        const { getByRole } = render(App);

        const saveButton = getByRole('button', { name: /save/i });
        expect(saveButton).toBeDisabled();
      }
    );

    it('should be enabled when there are changes', () => {
      mockedUseDataManager.mockImplementation(() =>
        mockDataManager({
          isModified: true,
          history: {
            undo() {},
          },
        })
      );

      const { getByRole } = render(App);

      const saveButton = getByRole('button', { name: /save/i });
      expect(saveButton).toBeEnabled();
    });
  });

  it('blocks folder-only deletion from navigation when reparenting would collide by case', async () => {
    const user = userEvent.setup();
    const contentStructure = createEmptyContentStructure();
    contentStructure.sections.collectionTypes.groups = [
      {
        id: 'grp_root',
        name: 'Root',
        parent: null,
        status: 'UNCHANGED',
        children: [
          { type: 'group', id: 'grp_delete' },
          { type: 'group', id: 'grp_existing' },
        ],
      },
      {
        id: 'grp_delete',
        name: 'Delete',
        parent: 'grp_root',
        status: 'UNCHANGED',
        children: [{ type: 'group', id: 'grp_child' }],
      },
      {
        id: 'grp_child',
        name: 'Blog',
        parent: 'grp_delete',
        status: 'UNCHANGED',
        children: [],
      },
      {
        id: 'grp_existing',
        name: 'blog',
        parent: 'grp_root',
        status: 'UNCHANGED',
        children: [],
      },
    ];
    mockedUseDataManager.mockImplementation(() =>
      mockDataManager({ contentStructure, deleteFolderOnly: mockDeleteFolderOnly })
    );

    render(App);

    await user.click(screen.getByRole('button', { name: 'Actions for Delete' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete folder' }));

    expect(
      screen.getByText(
        'This folder cannot be deleted because these folder names already exist in its destination: Blog.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Yes, delete' })).toBeDisabled();
    expect(mockDeleteFolderOnly).not.toHaveBeenCalled();
  });

  describe('unde redo discardAllChanges', () => {
    it('should render the undo item', async () => {
      const user = userEvent.setup();
      render(App);

      const moreActionsButton = screen.getByRole('button', { name: /More actions/i });
      await user.click(moreActionsButton);

      expect(await screen.findByRole('menuitem', { name: /undo/i })).toBeInTheDocument();
    });

    it('should render the redo item', async () => {
      const user = userEvent.setup();

      render(App);

      const moreActionsButton = screen.getByRole('button', { name: /More actions/i });
      await user.click(moreActionsButton);

      expect(await screen.findByRole('menuitem', { name: /redo/i })).toBeInTheDocument();
    });

    it('should render the discard item', async () => {
      const user = userEvent.setup();

      render(App);

      const moreActionsButton = screen.getByRole('button', { name: /More actions/i });
      await user.click(moreActionsButton);

      expect(await screen.findByRole('menuitem', { name: /discard/i })).toBeInTheDocument();
    });

    it('should render the undo item as disabled if not in development mode', async () => {
      const user = userEvent.setup();

      mockedUseDataManager.mockImplementation(() =>
        mockDataManager({
          history: {
            canUndo: true,
            undo: mockUndo,
          },
          isInDevelopmentMode: false,
        })
      );

      render(App);

      const moreActionsButton = screen.getByRole('button', { name: /More actions/i });
      await user.click(moreActionsButton);

      const undoItem = await screen.findByRole('menuitem', { name: /undo/i });
      expect(undoItem).toHaveAttribute('data-disabled');
    });

    it('should render the redo item as disabled if not in development mode', async () => {
      const user = userEvent.setup();

      mockedUseDataManager.mockImplementation(() =>
        mockDataManager({
          history: {
            canRedo: true,
            redo: mockRedo,
          },
          isInDevelopmentMode: false,
        })
      );

      render(App);

      const moreActionsButton = screen.getByRole('button', { name: /More actions/i });
      await user.click(moreActionsButton);

      const redoItem = await screen.findByRole('menuitem', { name: /redo/i });
      expect(redoItem).toHaveAttribute('data-disabled');
    });

    it('should render the discard item as disabled if not in development mode', async () => {
      const user = userEvent.setup();

      mockedUseDataManager.mockImplementation(() =>
        mockDataManager({
          history: {
            canDiscardAll: true,
            discardAllChanges: mockDiscardAllChanges,
          },
          isInDevelopmentMode: false,
        })
      );

      render(App);

      const moreActionsButton = screen.getByRole('button', { name: /More actions/i });
      await user.click(moreActionsButton);

      const discardItem = await screen.findByRole('menuitem', { name: /discard/i });
      expect(discardItem).toHaveAttribute('data-disabled');
    });

    it.each([
      {
        isModified: false,
      },
      {
        isModified: true,
      },
    ])('should enable the undo item when there are changes to undo', async (opts) => {
      const user = userEvent.setup();

      mockedUseDataManager.mockImplementation(() =>
        mockDataManager({
          ...opts,
          history: {
            canUndo: true,
            undo: mockUndo,
          },
          isInDevelopmentMode: true,
        })
      );

      render(App);

      const moreActionsButton = screen.getByRole('button', { name: /More actions/i });
      await user.click(moreActionsButton);

      const undoItem = await screen.findByText(/undo/i);
      expect(undoItem).not.toHaveAttribute('data-disabled');
    });

    it.each([
      {
        isModified: false,
      },
      {
        isModified: true,
      },
    ])('should enable the redo item when there are changes to redo', async (opts) => {
      const user = userEvent.setup();

      mockedUseDataManager.mockImplementation(() =>
        mockDataManager({
          ...opts,
          history: {
            canRedo: true,
            redo: mockRedo,
          },
          isInDevelopmentMode: true,
        })
      );

      render(App);

      const moreActionsButton = screen.getByRole('button', { name: /More actions/i });
      await user.click(moreActionsButton);

      const redoItem = await screen.findByText(/redo/i);
      expect(redoItem).not.toHaveAttribute('data-disabled');
    });

    it.each([
      {
        isModified: false,
      },
      {
        isModified: true,
      },
    ])('should enable the discard item when there are changes to discard', async (opts) => {
      const user = userEvent.setup();

      mockedUseDataManager.mockImplementation(() =>
        mockDataManager({
          ...opts,
          history: {
            canDiscardAll: true,
            discardAllChanges: mockDiscardAllChanges,
          },
          isInDevelopmentMode: true,
        })
      );

      render(App);

      const moreActionsButton = screen.getByRole('button', { name: /More actions/i });
      await user.click(moreActionsButton);

      const discardItem = await screen.findByText(/discard/i);
      expect(discardItem).not.toHaveAttribute('data-disabled');
    });

    it('should open the discard confirmation modal', async () => {
      const user = userEvent.setup();

      const { getByRole } = render(App);

      const moreActionsButton = screen.getByRole('button', { name: /More actions/i });
      await user.click(moreActionsButton);

      const discardItem = await screen.findByText(/discard/i);
      await user.click(discardItem);

      expect(getByRole('alertdialog')).toBeInTheDocument();
      expect(getByRole('button', { name: /confirm/i })).toBeInTheDocument();
      expect(getByRole('button', { name: /cancel/i })).toBeInTheDocument();
    });

    it('should close the discard confirmation modal', async () => {
      const user = userEvent.setup();

      render(App);

      const moreActionsButton = screen.getByRole('button', { name: /More actions/i });
      await user.click(moreActionsButton);

      const discardItem = await screen.findByText(/discard/i);
      await user.click(discardItem);

      expect(screen.getByRole('alertdialog')).toBeInTheDocument();

      const cancelButton = await screen.findByRole('button', { name: /cancel/i });
      await user.click(cancelButton);

      // test I can't find the dialog anymore
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(mockDiscardAllChanges).not.toHaveBeenCalled();
    });

    it('should call discardChanges after confirm', async () => {
      const user = userEvent.setup();

      render(App);

      const moreActionsButton = screen.getByRole('button', { name: /More actions/i });
      await user.click(moreActionsButton);

      const discardItem = await screen.findByText(/discard/i);
      await user.click(discardItem);

      const confirmButton = await screen.findByRole('button', { name: /confirm/i });
      await user.click(confirmButton);

      expect(mockDiscardAllChanges).toHaveBeenCalledTimes(1);
    });

    it('should call undoHandler', async () => {
      const user = userEvent.setup();

      render(App);

      const moreActionsButton = screen.getByRole('button', { name: /More actions/i });

      await user.click(moreActionsButton);

      const undoButton = await screen.findByText(/undo/i);
      await user.click(undoButton);

      expect(mockUndo).toHaveBeenCalledTimes(1);
    });

    it('should call redoHandler', async () => {
      const user = userEvent.setup();

      render(App);

      const moreActionsButton = screen.getByRole('button', { name: /More actions/i });

      await user.click(moreActionsButton);

      const redoButton = await screen.findByText(/redo/i);

      await user.click(redoButton);

      expect(mockRedo).toHaveBeenCalledTimes(1);
    });
  });

  describe('undo redo keyboard shortcuts', () => {
    it('should undo and redo the schema history when focus is outside editable fields', async () => {
      const user = userEvent.setup();

      render(App);

      await user.keyboard('{Control>}z{/Control}');
      expect(mockUndo).toHaveBeenCalledTimes(1);

      await user.keyboard('{Control>}y{/Control}');
      expect(mockRedo).toHaveBeenCalledTimes(1);
    });

    it('should keep native undo and redo when typing in an input', async () => {
      const user = userEvent.setup();

      render(
        <>
          {App}
          <input aria-label="Field name" />
        </>
      );

      const input = screen.getByRole('textbox', { name: 'Field name' });
      const defaultPrevented: boolean[] = [];
      // Registered after the component's listener, so it sees whether native undo was blocked.
      const recordShortcut = (e: KeyboardEvent) => {
        if (['z', 'Z', 'y'].includes(e.key)) {
          defaultPrevented.push(e.defaultPrevented);
        }
      };
      document.addEventListener('keydown', recordShortcut);

      await user.type(input, 'title');
      defaultPrevented.length = 0;
      await user.keyboard('{Control>}z{/Control}');
      await user.keyboard('{Meta>}z{/Meta}');
      await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
      await user.keyboard('{Control>}y{/Control}');

      expect(mockUndo).not.toHaveBeenCalled();
      expect(mockRedo).not.toHaveBeenCalled();
      expect(defaultPrevented).toEqual([false, false, false, false]);

      document.removeEventListener('keydown', recordShortcut);
    });

    it('should not touch the schema history while the form modal is open', async () => {
      mockedUseFormModalNavigation.mockImplementation(() =>
        mockFormModalNavigation({ isOpen: true, modalType: 'attribute' })
      );
      const user = userEvent.setup();

      render(App);

      await user.keyboard('{Control>}z{/Control}');
      await user.keyboard('{Control>}y{/Control}');

      expect(mockUndo).not.toHaveBeenCalled();
      expect(mockRedo).not.toHaveBeenCalled();
    });

    it('should not touch the schema history while a dialog is open', async () => {
      const user = userEvent.setup();

      render(
        <>
          {App}
          <div role="dialog">
            <button type="button">Inside dialog</button>
          </div>
        </>
      );

      await user.click(screen.getByRole('button', { name: 'Inside dialog' }));
      await user.keyboard('{Control>}z{/Control}');
      await user.keyboard('{Control>}y{/Control}');

      expect(mockUndo).not.toHaveBeenCalled();
      expect(mockRedo).not.toHaveBeenCalled();
    });
  });

  describe('search', () => {
    it('should render the search input', () => {
      render(App);

      expect(screen.getByRole('searchbox', { name: /search/i })).toBeInTheDocument();
    });

    it('Should call search.onChange when the input value changes', async () => {
      const user = userEvent.setup();

      render(App);

      const input = screen.getByRole('searchbox', { name: /search/i });
      await user.type(input, 'test');

      expect(input).toHaveValue('test');
      expect(mockSearchOnChange).toHaveBeenCalledTimes(4);
    });

    it('Should clear the search input when the clear button is clicked', async () => {
      const user = userEvent.setup();

      render(App);

      const input = screen.getByRole('searchbox', { name: /search/i });
      await user.type(input, 'test');

      expect(input).toHaveValue('test');

      const clearButton = screen.getByRole('button', { name: /clear/i });
      await user.click(clearButton);

      expect(input).toHaveValue('');
      expect(mockSearchOnChange).toHaveBeenCalledTimes(5);
    });
  });

  describe('folder navigation', () => {
    // A collection-types structure where "category" is nested inside a "Blog"
    // folder and "address" is left at the section root.
    const withBlogFolder = (): DataManagerContextValue['contentStructure'] => {
      const structure = createEmptyContentStructure();

      structure.sections.collectionTypes.groups = [
        {
          id: 'grp_blog',
          name: 'Blog',
          parent: null,
          status: 'UNCHANGED',
          children: [{ type: 'contentType', uid: 'api::category.category' as UID.ContentType }],
        },
      ];

      return structure;
    };

    it('renders each folder section with its content-type links', () => {
      render(App);

      expect(screen.getByRole('link', { name: 'address' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'category' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Homepage' })).toBeInTheDocument();
    });

    it('nests a content type inside its folder', () => {
      mockedUseDataManager.mockImplementation(() =>
        mockDataManager({ isModified: true, contentStructure: withBlogFolder() })
      );

      render(App);

      // The folder row exposes a toggle button labelled with the folder name.
      expect(screen.getByRole('button', { name: 'Blog' })).toBeInTheDocument();
      // Grouped and ungrouped content types both render.
      expect(screen.getByRole('link', { name: 'category' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'address' })).toBeInTheDocument();
    });

    it('collapses a folder, hiding its content types', async () => {
      const user = userEvent.setup();

      mockedUseDataManager.mockImplementation(() =>
        mockDataManager({ isModified: true, contentStructure: withBlogFolder() })
      );

      render(App);

      const folderToggle = screen.getByRole('button', { name: 'Blog' });
      expect(folderToggle).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('link', { name: 'category' })).toBeInTheDocument();

      await user.click(folderToggle);

      expect(screen.getByRole('button', { name: 'Blog' })).toHaveAttribute(
        'aria-expanded',
        'false'
      );
      // The nested content type is gone; the ungrouped one stays.
      expect(screen.queryByRole('link', { name: 'category' })).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'address' })).toBeInTheDocument();
    });

    it('filters the folder tree by the search value', async () => {
      const user = userEvent.setup();

      render(App);

      expect(screen.getByRole('link', { name: 'address' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'category' })).toBeInTheDocument();

      const input = screen.getByRole('searchbox', { name: /search/i });
      await user.type(input, 'address');

      expect(screen.getByRole('link', { name: 'address' })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'category' })).not.toBeInTheDocument();
    });
  });
});
