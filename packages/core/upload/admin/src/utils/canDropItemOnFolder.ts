import type { FolderNode } from '../../../shared/contracts/folders';
import type { DragItemData } from '../types/dnd';

// TODO: permission-aware droppables — server validates in v1.

export interface CanDropItemOnFolderParams {
  items: DragItemData[];
  targetFolderId: number | null;
  folderStructure: FolderNode[];
}

const findNode = (nodes: FolderNode[], id: number): FolderNode | null => {
  for (const node of nodes) {
    if (node.id === id) {
      return node;
    }

    const found = findNode(node.children, id);
    if (found) {
      return found;
    }
  }

  return null;
};

const collectDescendantIds = (node: FolderNode): Set<number> => {
  const ids = new Set<number>();

  const walk = (current: FolderNode) => {
    for (const child of current.children) {
      if (child.id != null) {
        ids.add(child.id);
      }
      walk(child);
    }
  };

  walk(node);
  return ids;
};

export const isFolderDescendantOf = (
  folderStructure: FolderNode[],
  ancestorId: number,
  candidateId: number
): boolean => {
  if (ancestorId === candidateId) {
    return true;
  }

  const ancestorNode = findNode(folderStructure, ancestorId);
  if (!ancestorNode) {
    return false;
  }

  return collectDescendantIds(ancestorNode).has(candidateId);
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

  // Last, so a drop where the items already are stays silent even in a read-only folder
  const target = findNode(folderStructure, targetFolderId);

  if (target?.readOnly) {
    return { kind: 'read-only', reason: target.readOnlyReason };
  }

  return null;
};

/** The one rule for drops, the drop highlight and the move dialog's destinations */
export const canDropItemOnFolder = (params: CanDropItemOnFolderParams): boolean =>
  getDropRefusal(params) === null;
