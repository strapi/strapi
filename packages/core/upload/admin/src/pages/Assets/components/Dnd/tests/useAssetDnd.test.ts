import { renderHook } from '@testing-library/react';

import { useFileDraggable, useFolderDraggableDroppable } from '../useAssetDnd';
import { useFolderTreeDroppable } from '../useFolderTreeDroppable';

const mockUseDraggable = jest.fn();
const mockUseDroppable = jest.fn();
const mockUseDndContext = jest.fn();
const mockIsValidDropTarget = jest.fn();
const mockUseGetFolderStructureQuery = jest.fn();

jest.mock('@dnd-kit/core', () => ({
  useDraggable: (config: unknown) => mockUseDraggable(config),
  useDroppable: (config: unknown) => mockUseDroppable(config),
  useDndContext: () => mockUseDndContext(),
}));

jest.mock('../AssetsDndProvider', () => ({
  useAssetsDndOptional: () => ({
    isMovePending: false,
    isValidDropTarget: mockIsValidDropTarget,
  }),
}));

jest.mock('../../../../../services/folders', () => ({
  useGetFolderStructureQuery: () => mockUseGetFolderStructureQuery(),
}));

describe('useFileDraggable', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseDraggable.mockReturnValue({
      attributes: {},
      listeners: {},
      setNodeRef: jest.fn(),
      isDragging: false,
    });
  });

  it('uses folder id from a populated folder relation object', () => {
    renderHook(() =>
      useFileDraggable({
        id: 10,
        name: 'hero.png',
        folder: { id: 5 },
      })
    );

    expect(mockUseDraggable).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          kind: 'file',
          id: 10,
          name: 'hero.png',
          folderId: 5,
        },
      })
    );
  });

  it('uses null folderId when folder is null', () => {
    renderHook(() =>
      useFileDraggable({
        id: 10,
        name: 'hero.png',
        folder: null,
      })
    );

    expect(mockUseDraggable).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ folderId: null }),
      })
    );
  });

  it('uses numeric folder id directly', () => {
    renderHook(() =>
      useFileDraggable({
        id: 10,
        name: 'hero.png',
        folder: 7,
      })
    );

    expect(mockUseDraggable).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ folderId: 7 }),
      })
    );
  });
});

describe('provider-owned drop validity', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseDndContext.mockReturnValue({ active: { id: 'file:1' } });
    mockUseDraggable.mockReturnValue({
      attributes: {},
      listeners: {},
      setNodeRef: jest.fn(),
      isDragging: false,
    });
    mockUseDroppable.mockReturnValue({
      setNodeRef: jest.fn(),
      isOver: true,
    });
    mockIsValidDropTarget.mockReturnValue(true);
  });

  it("reads parentId from the folder's populated parent relation", () => {
    // This is the shape the folders list query returns (`populate: { parent: true }`);
    // the move dialog needs the real parent to offer the root and prune the no-op.
    const { result } = renderHook(() =>
      useFolderDraggableDroppable({ id: 2, name: '2023', parent: { id: 1 } })
    );

    expect(result.current.dragData).toEqual({ kind: 'folder', id: 2, name: '2023', parentId: 1 });
  });

  it('reports a root-level folder as having no parent', () => {
    const { result } = renderHook(() =>
      useFolderDraggableDroppable({ id: 2, name: '2023', parent: null })
    );

    expect(result.current.dragData).toEqual({
      kind: 'folder',
      id: 2,
      name: '2023',
      parentId: null,
    });
  });

  it('uses centralized validity for in-view folder targets without fetching structure', () => {
    const { result } = renderHook(() =>
      useFolderDraggableDroppable({ id: 2, name: '2023', parent: 1 })
    );

    expect(mockUseGetFolderStructureQuery).not.toHaveBeenCalled();
    expect(mockIsValidDropTarget).toHaveBeenCalledWith(2);
    expect(result.current.showValidDropHighlight).toBe(true);
  });

  it('uses centralized validity for sidebar tree targets without fetching structure', () => {
    const { result } = renderHook(() => useFolderTreeDroppable({ id: 2, name: '2023' }));

    expect(mockUseGetFolderStructureQuery).not.toHaveBeenCalled();
    expect(mockIsValidDropTarget).toHaveBeenCalledWith(2);
    expect(result.current.showValidDropHighlight).toBe(true);
  });

  it('marks Home via null destination in the centralized lookup', () => {
    mockIsValidDropTarget.mockReturnValue(false);

    const { result } = renderHook(() => useFolderTreeDroppable({ id: null, name: 'Home' }));

    expect(mockIsValidDropTarget).toHaveBeenCalledWith(null);
    expect(result.current.showValidDropHighlight).toBe(false);
    expect(result.current.showInvalidDropCursor).toBe(true);
  });
});

describe('read-only items', () => {
  const reason = 'Central folders are managed in the Control center.';

  beforeEach(() => {
    jest.clearAllMocks();
    mockUseDndContext.mockReturnValue({ active: { id: 'file:1' } });
    // What dnd-kit returns for a disabled draggable
    mockUseDraggable.mockReturnValue({
      attributes: { role: 'button', 'aria-disabled': true, 'aria-roledescription': 'draggable' },
      listeners: {},
      setNodeRef: jest.fn(),
      isDragging: false,
    });
    mockUseDroppable.mockReturnValue({ setNodeRef: jest.fn(), isOver: true });
    mockIsValidDropTarget.mockReturnValue(true);
  });

  it('cannot drag a read-only file, and does not announce it as disabled', () => {
    const { result } = renderHook(() =>
      useFileDraggable({ id: 1, name: 'central.png', readOnly: true })
    );

    expect(mockUseDraggable).toHaveBeenCalledWith(expect.objectContaining({ disabled: true }));
    // It still opens, so it must not read as unavailable
    expect(result.current.attributes).not.toHaveProperty('aria-disabled');
    expect(result.current.listeners).toBeUndefined();
  });

  it('cannot drag a read-only folder, and a drop on it is refused with its reason', () => {
    const { result } = renderHook(() =>
      useFolderDraggableDroppable({
        id: 2,
        name: 'Central',
        readOnly: true,
        readOnlyReason: reason,
      })
    );

    expect(mockUseDraggable).toHaveBeenCalledWith(expect.objectContaining({ disabled: true }));
    expect(result.current.draggable.attributes).not.toHaveProperty('aria-disabled');
    expect(mockUseDroppable).toHaveBeenCalledWith(
      expect.objectContaining({
        disabled: false,
        data: expect.objectContaining({ readOnly: true, readOnlyReason: reason }),
      })
    );
    expect(result.current.showValidDropHighlight).toBe(false);
    expect(result.current.showInvalidDropCursor).toBe(true);
  });

  it('refuses a drop on a read-only folder of the sidebar tree, with its reason', () => {
    const { result } = renderHook(() =>
      useFolderTreeDroppable({ id: 2, name: 'Central', readOnly: true, readOnlyReason: reason })
    );

    expect(mockUseDroppable).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ readOnly: true, readOnlyReason: reason }),
      })
    );
    expect(result.current.showValidDropHighlight).toBe(false);
    expect(result.current.showInvalidDropCursor).toBe(true);
  });
});
