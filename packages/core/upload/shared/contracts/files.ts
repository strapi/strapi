import { errors } from '@strapi/utils';

import type { Data, UID } from '@strapi/types';

type SortOrder = 'ASC' | 'DESC';

type SortKey = 'createdAt' | 'name' | 'updatedAt';

// Abstract type for comparison operators where the keys are generic strings
type ComparisonOperators<T> = {
  [operator: string]: T | T[] | boolean; // Any string can be used as an operator key
};

// Abstract type for filter conditions with dynamic field names
export type FilterCondition<T> = {
  [field: string]: T | ComparisonOperators<T> | FilterCondition<T>; // Field names are dynamic and values are comparison operators
};

// Abstract type for filters where the logical operator (like $and) is a generic string
type Filters<T> = {
  [logicOperator: string]: FilterCondition<T>[]; // Logical operator key is a generic string
};

export type Query = {
  _q?: string;
  folderPath?: string;
  folder?:
    | null
    | number
    | {
        id: number;
      };
  page?:
    | string
    | number
    | {
        id: string | number;
      };
  pageSize?: string | number;
  pagination?: {
    pageSize: number;
  };
  sort?: `${SortKey}:${SortOrder}`;
  filters?: Filters<string | number | boolean>;
  state?: boolean;
};

type FileFormat = {
  name: string;
  hash: string;
  ext: string;
  mime: string;
  path: null | string;
  width: number;
  height: number;
  size: number;
  sizeInBytes: number;
  url: string;
};

export interface FocalPoint {
  x: number;
  y: number;
}

export interface File {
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
  alternativeText?: string | null;
  caption?: string | null;
  focalPoint?: FocalPoint | null;
  width?: number | null;
  height?: number | null;
  formats?:
    | Record<string, FileFormat>
    | {
        thumbnail: {
          url: string;
          width?: number;
          height?: number;
        };
        small?: {
          url: string;
          width?: number;
          height?: number;
        };
      }
    | null;
  hash: string;
  ext?: string;
  mime?: string;
  size?: number;
  sizeInBytes?: number;
  url?: string;
  previewUrl?: string | null;
  path?: string | null;
  provider?: string;
  provider_metadata?: Record<string, unknown> | null;
  isUrlSigned?: boolean;
  folder?: number | string | null;
  folderPath?: string;
  related?: {
    id: string | number;
    __type: string;
    __pivot: { field: string };
  }[];
  createdAt?: string;
  updatedAt?: string;
  createdBy?: number;
  publishedAt?: string;
  updatedBy?: number;
  isLocal?: boolean;
}

export type UploadFileInfo = Pick<
  File,
  'name' | 'alternativeText' | 'caption' | 'focalPoint' | 'folder'
> & {
  /** `POST /upload/files` only: the copied file. Not saved; plugins read it from the request */
  copyOf?: Data.ID | null;
};

export interface RawFile extends Blob {
  size: number;
  lastModified: number;
  name: string;
  type: string;
}

/**
 * `error.details` of a too-large upload, with `limit` in bytes:
 * - `FileTooBig`: `formidable.maxFileSize` on the `strapi::body` middleware
 * - `SizeLimitExceeded`: `upload.config.sizeLimit`, or the deprecated `setting` when that is the
 *   one that applied
 */
export type UploadTooLargeDetails =
  | { code: 'FileTooBig'; limit: number }
  | {
      code: 'SizeLimitExceeded';
      limit: number;
      setting?: 'upload.config.providerOptions.sizeLimit';
    };

export interface Pagination {
  page: number;
  pageSize: number;
  pageCount: number;
  total: number;
}

/**
 * GET /upload/files - Get files
 */
export declare namespace GetFiles {
  export interface Request {
    body: {};
    query: {
      page?: string;
      pageSize?: string;
      folder: number | null;
      sort?: `${SortKey}:${SortOrder}`;
    };
  }

  export interface Response {
    data: {
      results: File[];
      pagination: Pagination;
    };
    error?: errors.ApplicationError | errors.NotFoundError;
  }
}

/**
 * GET /upload/files/:id - Get specific file
 */
export declare namespace GetFile {
  export interface Request {
    params: { id: number };
    query: {};
  }

  export interface Response {
    data: File;
    error?: errors.ApplicationError | errors.NotFoundError;
  }
}

export type ReferenceStatus = 'published' | 'modified' | 'draft';

/**
 * A document that uses an asset. `versions` has one item per locale using the asset; `locale` is
 * `null` for content types that are not localized.
 */
export interface FileReference {
  documentId: Data.DocumentID;
  contentType: { uid: UID.ContentType; displayName: string };
  title: string | null;
  status: ReferenceStatus;
  /**
   * Whether the asset sits in a required media field (direct, or in a component or a dynamic
   * zone) of a version the user can read, draft or published, in any locale. It flags a field
   * that may be left empty without the asset, so a document that only exists as a draft counts,
   * and so does a multiple media field that would keep other assets.
   */
  requiredField: boolean;
  versions: { locale: string | null; status: ReferenceStatus }[];
}

/**
 * GET /upload/files/:id/references - Get the documents that use a file
 */
export declare namespace GetFileReferences {
  export interface Request {
    params: { id: Data.ID };
    query: {
      page?: number;
      pageSize?: number;
      status?: ReferenceStatus;
      search?: string;
    };
  }

  export interface Response {
    data: FileReference[];
    meta: {
      pagination: Pagination;
      /** Computed before `status` and `search`: published + modified + draft + hidden = total */
      counts: Record<'total' | ReferenceStatus | 'hidden', number>;
    };
    error?: errors.ApplicationError | errors.NotFoundError | errors.ForbiddenError;
  }
}

/** A file and the number of documents that use it; `0` when it is unused */
export interface FileUsageCount {
  id: Data.ID;
  name: string;
  documents: number;
}

/**
 * POST /upload/files/usage-count - Count the documents that use a selection of files and folders
 *
 * Documents are counted once, whatever their versions and locales, and whatever the read
 * permissions of the user. A folder counts the files of all its subfolders. A selection holding a
 * file the user cannot read, directly or through a folder, is refused with a 403.
 */
export declare namespace GetFilesUsageCount {
  export interface Request {
    body: {
      /** At most 5000; numeric strings are accepted */
      fileIds?: Data.ID[];
      /** At most 500; numeric strings are accepted */
      folderIds?: Data.ID[];
    };
  }

  export interface Response {
    data: {
      /** The selected files, in the order of the request */
      files: FileUsageCount[];
      /** The selected folders, in the order of the request */
      folders: {
        id: Data.ID;
        /** The files inside, subfolders included */
        assets: number;
        /** The unique documents using a file inside */
        documents: number;
        /** The files inside that are used */
        usedFiles: FileUsageCount[];
      }[];
    };
    meta: {
      /**
       * `assets` and `usedAssets` count each file of the selection once, and `total` each
       * document once. `published` and `requiredField` are not buckets of `total`: documents with
       * a selected file in a published version, and in a required media field.
       */
      counts: Record<'assets' | 'usedAssets' | 'total' | 'published' | 'requiredField', number>;
    };
    error?: errors.ApplicationError | errors.ValidationError | errors.ForbiddenError;
  }
}

/**
 * POST /upload/actions/bulk-delete - Delete Files
 */
export declare namespace BulkDeleteFiles {
  export interface Request {
    body: {
      fileIds: number[];
    };
  }

  export interface Response {
    data: {
      data: {
        files: File[];
        folders: [];
      };
    };
    error?: errors.ApplicationError | errors.ValidationError;
  }
}

/**
 * POST /upload/actions/bulk-move - Move Files
 */
export declare namespace BulkMoveFiles {
  export interface Request {
    body: {
      fileIds: number[];
      destinationFolderId: number;
    };
  }

  export interface Response {
    data: {
      data: {
        files: File[];
        folders: [];
      };
    };
    error?: errors.ApplicationError | errors.ValidationError;
  }
}

/**
 * DELETE /upload/files/:id - Delete a specific asset
 */
export declare namespace DeleteFile {
  export interface Request {
    params: { id: number };
    query: {};
  }

  export interface Response {
    data: File;
    error?: errors.ApplicationError | errors.NotFoundError;
  }
}

/**
 * POST /upload - Create a file
 * @deprecated Use CreateFilesStream instead
 */
export declare namespace CreateFile {
  export interface Request {
    body: FormData;
    files: File[];
  }
  export interface Response {
    data: File[];
    error?: errors.ApplicationError | errors.ValidationError;
  }
}

/**
 * POST /upload/files - Upload a single file
 *
 * Accepts one file per request (multipart `files` + `fileInfo`) and returns the
 * single created `File`. Does not run inline AI metadata generation.
 */
export declare namespace UploadFile {
  export interface Request {
    body: FormData;
  }
  export interface Response {
    data: File;
    error?: errors.ApplicationError | errors.ValidationError;
  }
}

/**
 * POST /upload/actions/upload-from-urls - Stream upload files with partial success support
 *
 * Still used by the URL upload flow (`uploadFromUrls`).
 */
export declare namespace CreateFilesStream {
  export interface FileUploadError {
    name: string;
    message: string;
  }
  export interface Request {
    body: FormData;
  }
  export interface Response {
    data: File[];
    errors?: FileUploadError[];
  }
}

/**
 * POST /upload/actions/upload-from-urls - SSE streaming event types
 *
 * The endpoint streams Server-Sent Events as each file is processed.
 * The final `stream:complete` event carries the same shape as CreateFilesStream.Response.
 */
export declare namespace CreateFilesStreamEvents {
  export interface FileFetchingEvent {
    url: string;
    index: number;
    total: number;
  }

  /**
   * Byte progress of the remote -> server temp file transfer, throttled server-side.
   *
   * `loadedBytes` / `totalBytes` rather than `loaded` / `total`: `total` already means
   * "number of files in the batch" on the fetching and uploading events.
   *
   * `totalBytes` is `null` when the remote sent no usable `Content-Length` — consumers must
   * leave the row indeterminate rather than invent a denominator.
   */
  export interface FileProgressEvent {
    index: number;
    loadedBytes: number;
    totalBytes: number | null;
    phase: 'fetch';
  }

  export interface FileUploadingEvent {
    name: string;
    index: number;
    total: number;
    size: number;
  }

  export interface FileCompleteEvent {
    name: string;
    index: number;
    file: File;
  }

  export interface FileErrorEvent {
    name: string;
    index: number;
    message: string;
    /** `details` of the `ApplicationError` that failed the file, if any. */
    details?: UploadTooLargeDetails | Record<string, unknown>;
  }

  export interface StreamCompleteEvent {
    data: File[];
    errors: CreateFilesStream.FileUploadError[];
  }

  export type SSEEventMap = {
    'file:fetching': FileFetchingEvent;
    'file:progress': FileProgressEvent;
    'file:uploading': FileUploadingEvent;
    'file:complete': FileCompleteEvent;
    'file:error': FileErrorEvent;
    'stream:complete': StreamCompleteEvent;
  };
}

/**
 * POST /upload?id=:id - Update asset
 */
export declare namespace UpdateFile {
  export interface Request {
    body: FormData;
    params: { id: number };
  }
  export interface Response {
    data: File;
    error?: errors.ApplicationError | errors.ValidationError;
  }
}

/**
 * POST /upload/actions/bulk-update - Bulk update files
 */
export declare namespace BulkUpdateFiles {
  export interface Request {
    body: {
      updates: Array<{
        id: number;
        fileInfo: {
          name?: string;
          alternativeText?: string | null;
          caption?: string | null;
          focalPoint?: FocalPoint | null;
          folder?: number | null;
        };
      }>;
    };
  }

  export interface Response {
    data: File[];
    error?: errors.ApplicationError | errors.ValidationError;
  }
}

/**
 * GET /upload/ai-metadata-jobs/pending-count - Get count of images without metadata
 *
 * The counts are the bare response body, not wrapped in `{ data }`. Failures
 * come back as a Strapi error response instead.
 */
export declare namespace GetAIMetadataPendingCount {
  export interface Request {
    query: {};
  }

  export interface Response {
    imagesWithoutMetadataCount: number;
    totalImages: number;
  }
}

/**
 * POST /upload/ai-metadata-jobs - Create a backfill job over every image missing metadata
 *
 * The created job, or a zero count when no image misses metadata, is the bare
 * response body, not wrapped in `{ data }`. Failures come back as a Strapi
 * error response instead.
 */
export declare namespace CreateAIMetadataJob {
  export interface Request {
    body: {};
  }

  export type Response =
    | {
        jobId: number;
        status: 'pending';
      }
    | {
        count: 0;
        message: string;
      };
}

/**
 * POST /upload/actions/generate-ai-metadata - Generate AI metadata for selected files
 *
 * Synchronous (no job): generates and persists alt text / caption for the given
 * files and reports the outcome per file. Non-images are `skipped`; ids that no
 * longer exist and files whose generation failed are reported as `error` rather
 * than failing the whole request.
 */
export declare namespace GenerateAIMetadata {
  export type FileStatus = 'success' | 'skipped' | 'error';

  export interface FileResult {
    id: number;
    status: FileStatus;
    error?: string;
  }

  export interface Request {
    body: {
      fileIds: number[];
    };
  }

  export interface Response {
    data: FileResult[];
    error?: errors.ApplicationError | errors.ValidationError;
  }
}

/** User object returned when createdBy is populated (GET /upload/files/:id) */
export interface PopulatedCreatedBy {
  id: number;
  firstname?: string;
  lastname?: string;
  username?: string | null;
  email?: string;
}

export type AssetWithPopulatedCreatedBy = Omit<File, 'createdBy'> & {
  createdBy?: PopulatedCreatedBy | null;
};
