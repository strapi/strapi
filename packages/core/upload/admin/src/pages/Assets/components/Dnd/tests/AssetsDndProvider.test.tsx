import { act, render, screen, waitFor } from '@tests/utils';

import { emptyItemLocations, type ItemLocations } from '../../../../../utils/itemLocations';
import { AssetSelectionProvider, useAssetSelection } from '../../../hooks/useAssetSelection';
import { assetKey, folderKey } from '../../../utils/selection';
import { AssetsDndProvider, useAssetsDnd } from '../AssetsDndProvider';

import type { FolderNode } from '../../../../../../../shared/contracts/folders';
import type { DragEndEvent, DragStartEvent, Modifier } from '@dnd-kit/core';

const mockToggleNotification = jest.fn();
const mockBulkMoveUnwrap = jest.fn().mockResolvedValue({});
const mockBulkMove = jest.fn().mockReturnValue({ unwrap: mockBulkMoveUnwrap });

let mockIsMovePending = false;
let mockFolderStructureLoaded = true;

const folderStructure: FolderNode[] = [
  {
    id: 1,
    name: 'Marketing',
    children: [{ id: 2, name: '2023', children: [] }],
  },
  { id: 5, name: 'Sibling', children: [] },
];

jest.mock('../../../../../services/folders', () => ({
  useBulkMoveMutation: () => [mockBulkMove, { isLoading: mockIsMovePending }],
  useGetFolderStructureQuery: () => ({
    data: mockFolderStructureLoaded ? folderStructure : undefined,
  }),
}));

jest.mock('@strapi/admin/strapi-admin', () => ({
  ...jest.requireActual('@strapi/admin/strapi-admin'),
  useNotification: () => ({ toggleNotification: mockToggleNotification }),
}));

let overlayModifiers: Modifier[] | undefined;
let triggerDragStart: ((event: DragStartEvent) => void) | undefined;
let triggerDragEnd: ((event: DragEndEvent) => void) | undefined;
let triggerDragCancel: (() => void) | undefined;

jest.mock('@dnd-kit/core', () => {
  const actual = jest.requireActual('@dnd-kit/core');

  return {
    ...actual,
    DndContext: ({
      onDragStart,
      onDragEnd,
      onDragCancel,
      ...props
    }: React.ComponentProps<typeof actual.DndContext>) => {
      triggerDragStart = onDragStart;
      triggerDragEnd = onDragEnd;
      triggerDragCancel = onDragCancel;

      return (
        <actual.DndContext
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onDragCancel={onDragCancel}
          {...props}
        />
      );
    },
    DragOverlay: ({ modifiers, ...props }: React.ComponentProps<typeof actual.DragOverlay>) => {
      overlayModifiers = modifiers;

      return <actual.DragOverlay modifiers={modifiers} {...props} />;
    },
  };
});

const MovePendingProbe = () => {
  const { isMovePending } = useAssetsDnd();

  return <div data-testid="move-pending">{String(isMovePending)}</div>;
};

const ValidityProbe = ({ targetId }: { targetId: number | null }) => {
  const { isValidDropTarget } = useAssetsDnd();

  return <div data-testid="valid-target">{String(isValidDropTarget(targetId))}</div>;
};

const RootValidityProbe = () => {
  const { isValidDropTarget } = useAssetsDnd();

  return <div data-testid="valid-root-target">{String(isValidDropTarget(null))}</div>;
};

const SelectionProbe = () => {
  const { selectedKeys } = useAssetSelection();

  return <div data-testid="selection-size">{selectedKeys.size}</div>;
};

const SeedSelection = ({ keys }: { keys: string[] }) => {
  const { toggle, selectedKeys } = useAssetSelection();

  return (
    <button
      type="button"
      data-testid="seed-selection"
      onClick={() => {
        keys.forEach((key) => {
          if (!selectedKeys.has(key as never)) {
            toggle(key as never);
          }
        });
      }}
    >
      seed
    </button>
  );
};

const validDragEndEvent: DragEndEvent = {
  activatorEvent: new Event('pointerup'),
  active: {
    id: 'file:10',
    data: {
      current: {
        kind: 'file',
        id: 10,
        name: 'hero.png',
        folderId: 5,
      },
    },
    rect: { current: { initial: null, translated: null } },
  },
  collisions: null,
  delta: { x: 0, y: 0 },
  over: {
    id: 'folder-target:2',
    data: {
      current: {
        kind: 'folder-target',
        id: 2,
        name: '2023',
      },
    },
    rect: { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 },
    disabled: false,
  },
};

const fileDragStartEvent: DragStartEvent = {
  activatorEvent: new Event('pointerdown'),
  active: validDragEndEvent.active,
};

/** Minimal stand-in for a loaded list: only the ids given are known. */
const locationsOf = (
  files: Record<number, number | null>,
  folders: Record<number, number | null>
): ItemLocations => ({
  fileFolderId: (id) => (id in files ? files[id] : undefined),
  folderParentId: (id) => (id in folders ? folders[id] : undefined),
});

const setup = (
  ui?: React.ReactNode,
  options?: Parameters<typeof render>[1],
  locations: ItemLocations = emptyItemLocations
) =>
  render(
    <AssetSelectionProvider>
      <AssetsDndProvider locations={locations}>
        <MovePendingProbe />
        <ValidityProbe targetId={2} />
        <RootValidityProbe />
        <SelectionProbe />
        {ui}
      </AssetsDndProvider>
    </AssetSelectionProvider>,
    options
  );

describe('AssetsDndProvider', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsMovePending = false;
    mockBulkMoveUnwrap.mockResolvedValue({});
    overlayModifiers = undefined;
    triggerDragStart = undefined;
    triggerDragEnd = undefined;
    triggerDragCancel = undefined;
  });

  describe('isMovePending', () => {
    it('exposes isMovePending as false while bulk move is idle', () => {
      mockIsMovePending = false;
      setup();

      expect(screen.getByTestId('move-pending')).toHaveTextContent('false');
    });

    it('exposes isMovePending as true while bulk move is in flight', () => {
      mockIsMovePending = true;
      setup();

      expect(screen.getByTestId('move-pending')).toHaveTextContent('true');
    });
  });

  describe('Drag overlay placement', () => {
    it('keeps the drag chip centered on the cursor wherever the item was grabbed', () => {
      setup();

      expect(overlayModifiers).toHaveLength(1);

      const [modifier] = overlayModifiers!;
      const pointer = { x: 420, y: 310 };
      const chipRect = {
        top: 0,
        left: 0,
        width: 200,
        height: 48,
        right: 200,
        bottom: 48,
      };

      const transform = modifier({
        activatorEvent: new MouseEvent('pointerdown', {
          clientX: pointer.x,
          clientY: pointer.y,
        }),
        draggingNodeRect: chipRect,
        transform: { x: 0, y: 0, scaleX: 1, scaleY: 1 },
        active: null,
        over: null,
        activeNodeRect: null,
        containerNodeRect: null,
        overlayNodeRect: null,
        scrollableAncestors: [],
        scrollableAncestorRects: [],
        windowRect: null,
      });

      expect(chipRect.left + transform.x + chipRect.width / 2).toBe(pointer.x);
      expect(chipRect.top + transform.y + chipRect.height / 2).toBe(pointer.y);
    });
  });

  describe('Concurrent drag guard', () => {
    it('does not call bulkMove when a move is already pending', async () => {
      mockIsMovePending = true;
      setup();

      await act(async () => {
        triggerDragStart?.(fileDragStartEvent);
        triggerDragEnd?.(validDragEndEvent);
      });

      expect(mockBulkMove).not.toHaveBeenCalled();
      expect(mockToggleNotification).not.toHaveBeenCalled();
    });

    it('calls bulkMove when no move is pending and the drop is valid', async () => {
      mockIsMovePending = false;
      setup();

      await act(async () => {
        triggerDragStart?.(fileDragStartEvent);
        triggerDragEnd?.(validDragEndEvent);
      });

      await waitFor(() => {
        expect(mockBulkMove).toHaveBeenCalledWith({
          fileIds: [10],
          folderIds: [],
          destinationFolderId: 2,
        });
      });
    });
  });

  describe('Success messaging', () => {
    it('announces the rich move message with source and destination leaf names', async () => {
      setup();

      await act(async () => {
        triggerDragStart?.(fileDragStartEvent);
        triggerDragEnd?.(validDragEndEvent);
      });

      // Source is the dragged file's own folder (5 → "Sibling"), not the folder
      // currently open; destination folder 2 resolves to its leaf name "2023".
      await waitFor(() => {
        expect(mockToggleNotification).toHaveBeenCalledWith({
          type: 'success',
          message: '1 element has been moved from Sibling to 2023',
        });
      });
    });

    it('falls back to the shared move error message when the server sends no message', async () => {
      mockBulkMoveUnwrap.mockRejectedValueOnce({});
      setup();

      await act(async () => {
        triggerDragStart?.(fileDragStartEvent);
        triggerDragEnd?.(validDragEndEvent);
      });

      await waitFor(() => {
        expect(mockToggleNotification).toHaveBeenCalledWith({
          type: 'danger',
          message: 'An error occurred while moving the items.',
        });
      });
    });
  });

  describe('Selection-aware multi-drag', () => {
    it('moves the full selection when dragging a selected item', async () => {
      const { user } = setup(<SeedSelection keys={[assetKey(10), assetKey(20), folderKey(3)]} />);

      await user.click(screen.getByTestId('seed-selection'));
      expect(screen.getByTestId('selection-size')).toHaveTextContent('3');

      await act(async () => {
        triggerDragStart?.(fileDragStartEvent);
        triggerDragEnd?.(validDragEndEvent);
      });

      await waitFor(() => {
        expect(mockBulkMove).toHaveBeenCalledWith({
          fileIds: expect.arrayContaining([10, 20]),
          folderIds: [3],
          destinationFolderId: 2,
        });
      });

      await waitFor(() => {
        expect(screen.getByTestId('selection-size')).toHaveTextContent('0');
      });
    });

    it('locates the rest of the selection from the loaded rows, not the folder currently open', async () => {
      // Selected from a root-level search, folder 3 really lives under folder 1
      // — so dropping the selection onto folder 1 is a no-op for it. Deriving
      // its parent from `?folder=` (root) would have let the move through.
      const { user } = setup(
        <SeedSelection keys={[assetKey(10), folderKey(3)]} />,
        undefined,
        locationsOf({ 10: 5 }, { 3: 1 })
      );

      await user.click(screen.getByTestId('seed-selection'));

      await act(async () => {
        triggerDragStart?.(fileDragStartEvent);
        triggerDragEnd?.({
          ...validDragEndEvent,
          over: {
            id: 'folder-target:1',
            data: {
              current: {
                kind: 'folder-target',
                id: 1,
                name: 'Marketing',
              },
            },
            rect: { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 },
            disabled: false,
          },
        });
      });

      expect(mockBulkMove).not.toHaveBeenCalled();
      expect(mockToggleNotification).not.toHaveBeenCalled();
    });

    it('moves only the unselected item and preserves the unrelated selection', async () => {
      const { user } = setup(<SeedSelection keys={[assetKey(20), folderKey(3)]} />);

      await user.click(screen.getByTestId('seed-selection'));
      expect(screen.getByTestId('selection-size')).toHaveTextContent('2');

      await act(async () => {
        triggerDragStart?.(fileDragStartEvent);
        triggerDragEnd?.(validDragEndEvent);
      });

      await waitFor(() => {
        expect(mockBulkMove).toHaveBeenCalledWith({
          fileIds: [10],
          folderIds: [],
          destinationFolderId: 2,
        });
      });

      expect(screen.getByTestId('selection-size')).toHaveTextContent('2');
    });

    it('preserves selection when the drag is cancelled', async () => {
      const { user } = setup(<SeedSelection keys={[assetKey(10), assetKey(20)]} />);

      await user.click(screen.getByTestId('seed-selection'));

      await act(async () => {
        triggerDragStart?.(fileDragStartEvent);
        triggerDragCancel?.();
      });

      expect(mockBulkMove).not.toHaveBeenCalled();
      expect(screen.getByTestId('selection-size')).toHaveTextContent('2');
    });

    it('preserves selection when the move fails', async () => {
      mockBulkMoveUnwrap.mockRejectedValueOnce(new Error('boom'));
      const { user } = setup(<SeedSelection keys={[assetKey(10), assetKey(20)]} />);

      await user.click(screen.getByTestId('seed-selection'));

      await act(async () => {
        triggerDragStart?.(fileDragStartEvent);
        triggerDragEnd?.(validDragEndEvent);
      });

      await waitFor(() => {
        expect(mockToggleNotification).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'danger' })
        );
      });

      expect(screen.getByTestId('selection-size')).toHaveTextContent('2');
    });
  });

  describe('Centralized target validity', () => {
    it('exposes O(1) validity for the active drag set', async () => {
      setup();

      expect(screen.getByTestId('valid-target')).toHaveTextContent('false');

      await act(async () => {
        triggerDragStart?.(fileDragStartEvent);
      });

      await waitFor(() => {
        expect(screen.getByTestId('valid-target')).toHaveTextContent('true');
      });
    });
  });

  describe('Read-only targets', () => {
    const reason = 'Central folders are managed in the Control center.';

    // The flag comes from the folder structure, the source of the one drop rule
    beforeEach(() => {
      folderStructure[1].readOnly = true;
      folderStructure[1].readOnlyReason = reason;
      folderStructure[0].children[0].readOnly = true;
      folderStructure[0].children[0].readOnlyReason = reason;
    });

    afterEach(() => {
      for (const node of [folderStructure[1], folderStructure[0].children[0]]) {
        delete node.readOnly;
        delete node.readOnlyReason;
      }
    });

    it('stays silent on a drop on the read-only folder the file already lives in', async () => {
      setup();

      await act(async () => {
        triggerDragStart?.(fileDragStartEvent);
        triggerDragEnd?.({
          ...validDragEndEvent,
          over: {
            ...validDragEndEvent.over!,
            id: 'folder-target:5',
            data: { current: { kind: 'folder-target', id: 5, name: 'Sibling' } },
          },
        });
      });

      expect(mockBulkMove).not.toHaveBeenCalled();
      expect(mockToggleNotification).not.toHaveBeenCalled();
    });

    it('moves nothing into a read-only folder of the sidebar tree and says why', async () => {
      setup();

      await act(async () => {
        triggerDragStart?.(fileDragStartEvent);
        triggerDragEnd?.({
          ...validDragEndEvent,
          over: {
            ...validDragEndEvent.over!,
            id: 'folder-tree-target:2',
            data: { current: { kind: 'folder-tree-target', id: 2, name: '2023' } },
          },
        });
      });

      expect(mockBulkMove).not.toHaveBeenCalled();
      expect(mockToggleNotification).toHaveBeenCalledWith({ type: 'warning', message: reason });
    });

    it('moves nothing into a read-only folder and says why', async () => {
      setup();

      await act(async () => {
        triggerDragStart?.(fileDragStartEvent);
        triggerDragEnd?.(validDragEndEvent);
      });

      expect(mockBulkMove).not.toHaveBeenCalled();
      expect(mockToggleNotification).toHaveBeenCalledWith({
        type: 'warning',
        message: reason,
      });
    });
  });

  describe('Invalid drop guard', () => {
    describe('before the folder structure loads', () => {
      beforeEach(() => {
        mockFolderStructureLoaded = false;
      });

      afterEach(() => {
        mockFolderStructureLoaded = true;
      });

      // Its read-only flag is unknown yet, and the drop highlight already refuses it
      it('moves nothing into a folder and stays silent', async () => {
        setup();

        await act(async () => {
          triggerDragStart?.(fileDragStartEvent);
          triggerDragEnd?.(validDragEndEvent);
        });

        expect(mockBulkMove).not.toHaveBeenCalled();
        expect(mockToggleNotification).not.toHaveBeenCalled();
      });
    });

    it('does not call bulkMove when dropping a folder onto a descendant', async () => {
      setup();

      await act(async () => {
        triggerDragStart?.({
          activatorEvent: new Event('pointerdown'),
          active: {
            id: 'folder:1',
            data: {
              current: {
                kind: 'folder',
                id: 1,
                name: 'Marketing',
                parentId: null,
              },
            },
            rect: { current: { initial: null, translated: null } },
          },
        });
        triggerDragEnd?.({
          ...validDragEndEvent,
          active: {
            ...validDragEndEvent.active,
            id: 'folder:1',
            data: {
              current: {
                kind: 'folder',
                id: 1,
                name: 'Marketing',
                parentId: null,
              },
            },
          },
          over: {
            id: 'folder-target:2',
            data: {
              current: {
                kind: 'folder-target',
                id: 2,
                name: '2023',
              },
            },
            rect: { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 },
            disabled: false,
          },
        });
      });

      expect(mockBulkMove).not.toHaveBeenCalled();
      expect(mockToggleNotification).not.toHaveBeenCalled();
    });

    it('does not call bulkMove when dropping a file onto its current folder', async () => {
      // The current folder is 2, so a drop onto folder 2 is a no-op.
      setup(undefined, { initialEntries: [{ search: '?folder=2' }] });

      await act(async () => {
        triggerDragStart?.({
          activatorEvent: new Event('pointerdown'),
          active: {
            ...validDragEndEvent.active,
            data: {
              current: {
                kind: 'file',
                id: 10,
                name: 'hero.png',
                folderId: 2,
              },
            },
          },
        });
        triggerDragEnd?.({
          ...validDragEndEvent,
          active: {
            ...validDragEndEvent.active,
            data: {
              current: {
                kind: 'file',
                id: 10,
                name: 'hero.png',
                folderId: 2,
              },
            },
          },
          over: {
            id: 'folder-target:2',
            data: {
              current: {
                kind: 'folder-target',
                id: 2,
                name: '2023',
              },
            },
            rect: { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 },
            disabled: false,
          },
        });
      });

      expect(mockBulkMove).not.toHaveBeenCalled();
      expect(mockToggleNotification).not.toHaveBeenCalled();
    });
  });

  describe('Sidebar tree drop targets', () => {
    it('calls bulkMove when dropping onto a sidebar folder row', async () => {
      setup();

      await act(async () => {
        triggerDragStart?.(fileDragStartEvent);
        triggerDragEnd?.({
          ...validDragEndEvent,
          over: {
            id: 'folder-tree-target:2',
            data: {
              current: {
                kind: 'folder-tree-target',
                id: 2,
                name: '2023',
              },
            },
            rect: { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 },
            disabled: false,
          },
        });
      });

      await waitFor(() => {
        expect(mockBulkMove).toHaveBeenCalledWith({
          fileIds: [10],
          folderIds: [],
          destinationFolderId: 2,
        });
      });
    });

    it('calls bulkMove with null destination when dropping onto Home', async () => {
      // The current folder is 5, so dropping onto Home (root) is a real move.
      setup(undefined, { initialEntries: [{ search: '?folder=5' }] });

      await act(async () => {
        triggerDragStart?.(fileDragStartEvent);
        triggerDragEnd?.({
          ...validDragEndEvent,
          over: {
            id: 'folder-tree-target:home',
            data: {
              current: {
                kind: 'folder-tree-target',
                id: null,
                name: 'Home',
              },
            },
            rect: { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 },
            disabled: false,
          },
        });
      });

      await waitFor(() => {
        expect(mockBulkMove).toHaveBeenCalledWith({
          fileIds: [10],
          folderIds: [],
          destinationFolderId: null,
        });
      });
    });

    it('treats Home as a valid drop when dragging items out of a subfolder', async () => {
      // The dragged folder's row carries its populated parent (2), so Home
      // (root) is a legitimate destination.
      setup(undefined, { initialEntries: [{ search: '?folder=2' }] });

      await act(async () => {
        triggerDragStart?.({
          activatorEvent: new Event('pointerdown'),
          active: {
            id: 'folder:3',
            data: {
              current: {
                kind: 'folder',
                id: 3,
                name: 'Campaign',
                parentId: 2,
              },
            },
            rect: { current: { initial: null, translated: null } },
          },
        });
      });

      // Home highlights as a valid target for the current drag set.
      await waitFor(() => {
        expect(screen.getByTestId('valid-root-target')).toHaveTextContent('true');
      });

      await act(async () => {
        triggerDragEnd?.({
          ...validDragEndEvent,
          active: {
            ...validDragEndEvent.active,
            id: 'folder:3',
            data: {
              current: {
                kind: 'folder',
                id: 3,
                name: 'Campaign',
                parentId: 2,
              },
            },
          },
          over: {
            id: 'folder-tree-target:home',
            data: {
              current: {
                kind: 'folder-tree-target',
                id: null,
                name: 'Home',
              },
            },
            rect: { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 },
            disabled: false,
          },
        });
      });

      await waitFor(() => {
        expect(mockBulkMove).toHaveBeenCalledWith({
          fileIds: [],
          folderIds: [3],
          destinationFolderId: null,
        });
      });
    });

    it('rejects dropping a select-all set (with a folder active) back onto its current folder', async () => {
      // Select-all in folder 2, then grab a folder tile. Both the active row
      // and the loaded lookup say the set already lives in folder 2, so the
      // no-op guard must match.
      const { user } = setup(
        <SeedSelection keys={[folderKey(3), assetKey(10)]} />,
        { initialEntries: [{ search: '?folder=2' }] },
        locationsOf({ 10: 2 }, { 3: 2 })
      );

      await user.click(screen.getByTestId('seed-selection'));
      expect(screen.getByTestId('selection-size')).toHaveTextContent('2');

      await act(async () => {
        triggerDragStart?.({
          activatorEvent: new Event('pointerdown'),
          active: {
            id: 'folder:3',
            data: {
              current: {
                kind: 'folder',
                id: 3,
                name: 'Campaign',
                parentId: 2,
              },
            },
            rect: { current: { initial: null, translated: null } },
          },
        });
        triggerDragEnd?.({
          ...validDragEndEvent,
          active: {
            ...validDragEndEvent.active,
            id: 'folder:3',
            data: {
              current: {
                kind: 'folder',
                id: 3,
                name: 'Campaign',
                parentId: 2,
              },
            },
          },
          over: {
            id: 'folder-target:2',
            data: {
              current: {
                kind: 'folder-target',
                id: 2,
                name: '2023',
              },
            },
            rect: { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 },
            disabled: false,
          },
        });
      });

      expect(mockBulkMove).not.toHaveBeenCalled();
      expect(mockToggleNotification).not.toHaveBeenCalled();
    });

    it('does not call bulkMove when dropping a root item onto Home', async () => {
      setup();

      await act(async () => {
        triggerDragStart?.({
          activatorEvent: new Event('pointerdown'),
          active: {
            ...validDragEndEvent.active,
            data: {
              current: {
                kind: 'file',
                id: 10,
                name: 'hero.png',
                folderId: null,
              },
            },
          },
        });
        triggerDragEnd?.({
          ...validDragEndEvent,
          active: {
            ...validDragEndEvent.active,
            data: {
              current: {
                kind: 'file',
                id: 10,
                name: 'hero.png',
                folderId: null,
              },
            },
          },
          over: {
            id: 'folder-tree-target:home',
            data: {
              current: {
                kind: 'folder-tree-target',
                id: null,
                name: 'Home',
              },
            },
            rect: { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 },
            disabled: false,
          },
        });
      });

      expect(mockBulkMove).not.toHaveBeenCalled();
      expect(mockToggleNotification).not.toHaveBeenCalled();
    });
  });
});
