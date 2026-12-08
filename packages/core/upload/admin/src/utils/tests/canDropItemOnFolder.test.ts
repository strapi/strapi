import { canDropItemOnFolder, getDropRefusal, isFolderDescendantOf } from '../canDropItemOnFolder';

import type { FolderNode } from '../../../../shared/contracts/folders';
import type { DragItemData } from '../../types/dnd';

const folderStructure: FolderNode[] = [
  {
    id: 1,
    name: 'Marketing',
    children: [
      {
        id: 2,
        name: '2023',
        children: [
          { id: 3, name: 'Used', children: [] },
          { id: 4, name: 'Archive', children: [] },
        ],
      },
    ],
  },
  { id: 5, name: 'Sibling', children: [] },
];

describe('isFolderDescendantOf', () => {
  it('returns true when candidate is the ancestor itself', () => {
    expect(isFolderDescendantOf(folderStructure, 2, 2)).toBe(true);
  });

  it('returns true for nested descendants', () => {
    expect(isFolderDescendantOf(folderStructure, 2, 3)).toBe(true);
  });

  it('returns false for siblings and unrelated folders', () => {
    expect(isFolderDescendantOf(folderStructure, 2, 5)).toBe(false);
    expect(isFolderDescendantOf(folderStructure, 1, 5)).toBe(false);
  });

  it('returns true for descendants several levels down', () => {
    expect(isFolderDescendantOf(folderStructure, 1, 3)).toBe(true);
    expect(isFolderDescendantOf(folderStructure, 1, 4)).toBe(true);
  });

  it('returns false for a folder the structure does not list', () => {
    expect(isFolderDescendantOf(folderStructure, 1, 99)).toBe(false);
    expect(isFolderDescendantOf([], 1, 3)).toBe(false);
  });

  it('reads a refetched structure, not the one it saw first', () => {
    expect(isFolderDescendantOf(folderStructure, 5, 3)).toBe(false);

    // The same folders after "Used" moved into "Sibling"
    const refetched: FolderNode[] = [
      { id: 1, name: 'Marketing', children: [{ id: 2, name: '2023', children: [] }] },
      { id: 5, name: 'Sibling', children: [{ id: 3, name: 'Used', children: [] }] },
    ];

    expect(isFolderDescendantOf(refetched, 5, 3)).toBe(true);
    expect(isFolderDescendantOf(refetched, 2, 3)).toBe(false);
  });
});

describe('canDropItemOnFolder', () => {
  const fileItem: DragItemData = {
    kind: 'file',
    id: 10,
    name: 'hero.png',
    folderId: 5,
  };

  it('allows moving a file into a different folder', () => {
    expect(
      canDropItemOnFolder({
        items: [fileItem],
        targetFolderId: 2,
        folderStructure,
      })
    ).toBe(true);
  });

  it('blocks dropping a folder onto itself', () => {
    expect(
      canDropItemOnFolder({
        items: [{ kind: 'folder', id: 2, name: '2023', parentId: 1 }],
        targetFolderId: 2,
        folderStructure,
      })
    ).toBe(false);
  });

  it('blocks dropping a folder onto a descendant', () => {
    expect(
      canDropItemOnFolder({
        items: [{ kind: 'folder', id: 2, name: '2023', parentId: 1 }],
        targetFolderId: 3,
        folderStructure,
      })
    ).toBe(false);
  });

  it('blocks moving a file that is already in the target folder', () => {
    expect(
      canDropItemOnFolder({
        items: [{ kind: 'file', id: 10, name: 'hero.png', folderId: 2 }],
        targetFolderId: 2,
        folderStructure,
      })
    ).toBe(false);
  });

  it('blocks moving a folder that is already in the target folder', () => {
    expect(
      canDropItemOnFolder({
        items: [{ kind: 'folder', id: 2, name: '2023', parentId: 1 }],
        targetFolderId: 1,
        folderStructure,
      })
    ).toBe(false);
  });

  it('blocks when the target folder is part of the drag payload', () => {
    expect(
      canDropItemOnFolder({
        items: [
          { kind: 'folder', id: 5, name: 'Sibling', parentId: null },
          { kind: 'file', id: 11, name: 'doc.pdf', folderId: null },
        ],
        targetFolderId: 5,
        folderStructure,
      })
    ).toBe(false);
  });

  it('returns false for an empty payload', () => {
    expect(
      canDropItemOnFolder({
        items: [],
        targetFolderId: 2,
        folderStructure,
      })
    ).toBe(false);
  });

  describe('root target (destinationFolderId null)', () => {
    it('allows moving a nested file to root', () => {
      expect(
        canDropItemOnFolder({
          items: [{ kind: 'file', id: 10, name: 'hero.png', folderId: 2 }],
          targetFolderId: null,
          folderStructure,
        })
      ).toBe(true);
    });

    it('allows moving a nested folder to root', () => {
      expect(
        canDropItemOnFolder({
          items: [{ kind: 'folder', id: 2, name: '2023', parentId: 1 }],
          targetFolderId: null,
          folderStructure,
        })
      ).toBe(true);
    });

    it('blocks moving a file that is already at root', () => {
      expect(
        canDropItemOnFolder({
          items: [{ kind: 'file', id: 10, name: 'hero.png', folderId: null }],
          targetFolderId: null,
          folderStructure,
        })
      ).toBe(false);
    });

    it('blocks moving a folder that is already at root', () => {
      expect(
        canDropItemOnFolder({
          items: [{ kind: 'folder', id: 5, name: 'Sibling', parentId: null }],
          targetFolderId: null,
          folderStructure,
        })
      ).toBe(false);
    });
  });
});

describe('getDropRefusal', () => {
  const reason = 'Central folders are managed in the Control center.';
  const structure: FolderNode[] = [
    { id: 1, name: 'Central', readOnly: true, readOnlyReason: reason, children: [] },
    { id: 2, name: 'Own', children: [] },
  ];
  const file = (folderId: number | null): DragItemData => ({
    kind: 'file',
    id: 10,
    name: 'hero.png',
    folderId,
  });

  it('refuses a read-only folder with its reason, for drops and the move dialog alike', () => {
    expect(
      getDropRefusal({ items: [file(2)], targetFolderId: 1, folderStructure: structure })
    ).toEqual({ kind: 'read-only', reason });
    expect(
      canDropItemOnFolder({ items: [file(2)], targetFolderId: 1, folderStructure: structure })
    ).toBe(false);
  });

  it('keeps a move where the items already are invalid, so it stays silent', () => {
    expect(
      getDropRefusal({ items: [file(1)], targetFolderId: 1, folderStructure: structure })
    ).toEqual({ kind: 'invalid' });
  });

  it('refuses a folder the structure does not list yet, silently like the drop highlight', () => {
    expect(getDropRefusal({ items: [file(2)], targetFolderId: 1, folderStructure: [] })).toEqual({
      kind: 'invalid',
    });
    expect(
      getDropRefusal({ items: [file(2)], targetFolderId: 9, folderStructure: structure })
    ).toEqual({ kind: 'invalid' });
  });

  it('allows writable folders and the root', () => {
    expect(
      getDropRefusal({ items: [file(1)], targetFolderId: 2, folderStructure: structure })
    ).toBeNull();
    expect(
      getDropRefusal({ items: [file(1)], targetFolderId: null, folderStructure: structure })
    ).toBeNull();
  });
});
