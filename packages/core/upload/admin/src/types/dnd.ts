export interface DragFileData {
  kind: 'file';
  id: number;
  name: string;
  folderId: number | null;
}

export interface DragFolderData {
  kind: 'folder';
  id: number;
  name: string;
  parentId: number | null;
}

export type DragItemData = DragFileData | DragFolderData;

/** A read-only folder stays a drop target, so a drop on it can say why nothing moves */
interface ReadOnlyTarget {
  readOnly?: boolean;
  readOnlyReason?: string;
}

export interface FolderTargetData extends ReadOnlyTarget {
  kind: 'folder-target';
  id: number;
  name: string;
}

export interface FolderTreeTargetData extends ReadOnlyTarget {
  kind: 'folder-tree-target';
  id: number | null;
  name: string;
}

export interface BulkMovePayload {
  fileIds: number[];
  folderIds: number[];
}
