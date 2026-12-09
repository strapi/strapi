import type { Core, Data, Modules } from '@strapi/types';
import { errors } from '@strapi/utils';

type PaginationQuery = Modules.EntityService.Params.Pagination.PageNotation;

/** The Content Manager also returns `modified`. Without strict types, as on develop. */
type ModifiedStatus = Core.IsStrict extends true ? 'modified' : never;

export interface RelationResult {
  documentId: Modules.Documents.ID;
  id: Data.ID;
  status?: Modules.Documents.Params.PublicationStatus.Kind | ModifiedStatus;
  locale?: Modules.Documents.Params.Locale.StringNotation;
  [key: string]: any;
}

export interface Pagination {
  page: NonNullable<PaginationQuery['page']>;
  pageSize: NonNullable<PaginationQuery['pageSize']>;
  pageCount: number;
  total: number;
}

type RelationResponse =
  | {
      results: RelationResult[];
      pagination: Pagination;
      error?: never;
    }
  | {
      results?: never;
      pagination?: never;
      error: errors.ApplicationError | errors.YupValidationError;
    };

/**
 * GET /relations/:model/:targetField
 */
export declare namespace FindAvailable {
  export interface Params {
    model: string;
    targetField: string;
  }

  export interface Request {
    body: {};
    query: Partial<Pick<Pagination, 'pageSize' | 'page'>> & {
      id?: Data.ID;
      locale?: Modules.Documents.Params.Locale.StringNotation;
      status?: Modules.Documents.Params.PublicationStatus.Kind;
      _filter?: string;
      _q?: string;
      idsToOmit?: Modules.Documents.ID[];
      idsToInclude?: Modules.Documents.ID[];
    };
  }

  export type Response = RelationResponse;
}

/**
 * GET /relations/:model/:id/:targetField
 */
export declare namespace FindExisting {
  export interface Params {
    model: string;
    targetField: string;
    id?: Data.ID;
  }

  export interface Request {
    body: {};
    query: Partial<Pick<Pagination, 'pageSize' | 'page'>> & {
      locale?: string | null;
      _filter?: string;
      _q?: string;
      status?: Modules.Documents.Params.PublicationStatus.Kind;
      idsToOmit?: Modules.Documents.ID[];
      idsToInclude?: Modules.Documents.ID[];
    };
  }

  export type Response = RelationResponse;
}
