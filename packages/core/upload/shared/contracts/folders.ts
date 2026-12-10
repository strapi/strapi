import { errors } from '@strapi/utils';

export type SortOrder = 'ASC' | 'DESC';

export type SortKey = 'createdAt' | 'name' | 'updatedAt';

import type { File, Pagination } from './files';

export interface FolderDefinition extends Omit<Folder, 'children' | 'files' | 'parent'> {
  children?: {
    count: number;
  };
  createdAt?: string;
  documentId?: string;
  files?: {
    count: number;
  };
  folderUrl?: string;
  isSelectable?: boolean;
  locale?: string | null;
  publishedAt?: string;
  type: string;
  updatedAt?: string;
}

export interface Folder {
  id: number;
  name: string;
  /**
   * Set by a plugin's server code when the user may not edit, delete or move this
   * item. Core never sets it, and core's upload routes do not enforce it: it only
   * tells the admin what to show, so the plugin must refuse the changes itself.
   */
  readOnly?: boolean;
  /**
   * Why the item is read-only, shown to the user
   */
  readOnlyReason?: string;
  pathId?: number;
  /**
   * parent id
   */
  parent?: number | null | Folder;
  /**
   * children ids
   */
  children?: number[];
  path?: string;
  files?: File[];
  createdAt?: string;
  updatedAt?: string;
}

export type FolderNode = Partial<Omit<Folder, 'children'>> & {
  children: FolderNode[];
};

/**
 * GET /upload/folders/:id - Get specific folder
 */
export declare namespace GetFolder {
  export interface Request {
    params: { id: number };
    query: {};
  }

  export interface Response {
    data: Folder;
    error?: errors.ApplicationError | errors.NotFoundError;
  }
}

/**
 * GET /upload/folders - Get folders
 */
export declare namespace GetFolders {
  export interface Request {
    body: {};
    query: {
      /**
       * Pagination is opt-in: sending `page` and/or `pageSize` returns one page
       * and the `pagination` metadata (`pageSize` defaults to 10 when only
       * `page` is sent). Without them `pagination` is absent and every matching
       * folder is returned, unless the offset parameters `start`/`limit` are
       * used to slice the list.
       */
      page?: string;
      pageSize?: string;
      sort?: `${SortKey}:${SortOrder}`;
    };
  }

  export interface Response {
    data: Folder[];
    pagination?: Pagination;
    error?: errors.ApplicationError | errors.NotFoundError;
  }
}

/**
 * POST /upload/folders - Create folders
 */
export declare namespace CreateFolders {
  export interface Request {
    body: Pick<Folder, 'name' | 'parent'> & {
      /** Values of the plugins that add fields to the folder form, by plugin id */
      plugins?: Record<string, unknown>;
    };
  }

  export interface Response {
    data: Folder;
    error?: errors.ApplicationError | errors.ValidationError;
  }
}

/**
 * PUT /upload/folders/:id - Update a specific folder
 */
export declare namespace UpdateFolder {
  export interface Request {
    params: { id: number };
    query: {};
    body: {
      name: string;
      parent: number | null;
      /** Values of the plugins that add fields to the folder form, by plugin id */
      plugins?: Record<string, unknown>;
    };
  }

  export interface Response {
    data: Folder;
    error?: errors.ApplicationError | errors.NotFoundError;
  }
}

/**
 * GET /upload/folder-structure
 *
 * Return the structure of a folder.
 */
export declare namespace GetFolderStructure {
  export interface Request {
    query?: {};
  }

  export interface Response {
    data: {
      data: FolderNode[];
    };
    error?: errors.ApplicationError | errors.NotFoundError;
  }
}

/**
 * POST /upload/actions/bulk-delete - Delete Folder
 */
export declare namespace BulkDeleteFolders {
  export interface Request {
    body: {
      folderIds: number[];
    };
  }

  export interface Response {
    data: {
      data: {
        files: [];
        folders: FolderDefinition[];
      };
    };
    error?: errors.ApplicationError | errors.ValidationError;
  }
}

/**
 * POST /upload/actions/bulk-move - Move Folder
 */
export declare namespace BulkMoveFolders {
  export interface Request {
    body: {
      folderIds: number[];
      destinationFolderId: number | null; // null = Media Library root
    };
  }

  export interface Response {
    data: {
      data: {
        files: [];
        folders: Folder[];
      };
    };
    error?: errors.ApplicationError | errors.ValidationError;
  }
}
