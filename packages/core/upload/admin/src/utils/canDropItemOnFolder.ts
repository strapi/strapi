import type { FolderNode } from '../../../shared/contracts/folders';
import type { DragItemData } from '../types/dnd';

// TODO: permission-aware droppables — server validates in v1.

export interface CanDropItemOnFolderParams {
  items: DragItemData[];
  targetFolderId: number | null;
  folderStructure: FolderNode[];
}

interface IndexedFolder {
  node: FolderNode;
  parentId: number | null;
}

/**
 * `computeValidDropTargets` runs the rule once per folder at the start of every drag, so the tree
 * is indexed once per structure instead of walked on each call. The structure is the folder
 * structure query's data, which is replaced, not changed in place, when it refetches.
 */
const indexes = new WeakMap<FolderNode[], Map<number, IndexedFolder>>();

const getIndex = (folderStructure: FolderNode[]): Map<number, IndexedFolder> => {
  const cached = indexes.get(folderStructure);

  if (cached) {
    return cached;
  }

  const index = new Map<number, IndexedFolder>();

  const walk = (nodes: FolderNode[], parentId: number | null) => {
    for (const node of nodes) {
      if (node.id != null) {
        index.set(node.id, { node, parentId });
      }

      walk(node.children ?? [], node.id ?? null);
    }
  };

  walk(folderStructure, null);
  indexes.set(folderStructure, index);

  return index;
};

export const isFolderDescendantOf = (
  folderStructure: FolderNode[],
  ancestorId: number,
  candidateId: number
): boolean => {
  if (ancestorId === candidateId) {
    return true;
  }

  const index = getIndex(folderStructure);
  let parentId = index.get(candidateId)?.parentId ?? null;

  while (parentId !== null) {
    if (parentId === ancestorId) {
      return true;
    }

    parentId = index.get(parentId)?.parentId ?? null;
  }

  return false;
};

const isItemAtRoot = (item: DragItemData): boolean =>
  item.kind === 'file' ? item.folderId == null : item.parentId == null;

/**
 * Why a drop is refused, or `null` when it is allowed. `invalid` covers the moves that make no
 * sense (into itself, below itself, where the items already are), which stay silent; `read-only`
 * is a folder the server sent as read-only, which the drop handler explains with its reason.
 */
export type DropRefusal = { kind: 'invalid' } | { kind: 'read-only'; reason?: string };

const INVALID: DropRefusal = { kind: 'invalid' };

export const getDropRefusal = ({
  items,
  targetFolderId,
  folderStructure,
}: CanDropItemOnFolderParams): DropRefusal | null => {
  if (items.length === 0) {
    return INVALID;
  }

  if (targetFolderId === null) {
    return items.some((item) => !isItemAtRoot(item)) ? null : INVALID;
  }

  const draggedFolderIds = new Set(
    items
      .filter((item): item is Extract<DragItemData, { kind: 'folder' }> => item.kind === 'folder')
      .map((item) => item.id)
  );

  if (draggedFolderIds.has(targetFolderId)) {
    return INVALID;
  }

  for (const folderId of draggedFolderIds) {
    if (isFolderDescendantOf(folderStructure, folderId, targetFolderId)) {
      return INVALID;
    }
  }

  for (const item of items) {
    if (item.kind === 'file' && item.folderId === targetFolderId) {
      return INVALID;
    }

    if (item.kind === 'folder' && item.parentId === targetFolderId) {
      return INVALID;
    }
  }

  const target = getIndex(folderStructure).get(targetFolderId)?.node;

  // A folder the structure does not list yet (still loading, or its request failed) has no known
  // flag. The drop highlight already refuses it, so the drop does too, silently.
  if (!target) {
    return INVALID;
  }

  // Last, so a drop where the items already are stays silent even in a read-only folder
  if (target.readOnly) {
    return { kind: 'read-only', reason: target.readOnlyReason };
  }

  return null;
};

/** The one rule for drops, the drop highlight and the move dialog's destinations */
export const canDropItemOnFolder = (params: CanDropItemOnFolderParams): boolean =>
  getDropRefusal(params) === null;
