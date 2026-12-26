import type { ReactNode } from 'react';

import type { Document } from '../hooks/useDocument';
import type { ListCellMeta } from '../hooks/useDocumentLayout';
import type { Filters } from '@strapi/admin/strapi-admin';
import type { UID } from '@strapi/types';
import type { MessageDescriptor } from 'react-intl';

/**
 * Shape of a filter passed through the `INJECT_LIST_VIEW_FILTERS` hook.
 *
 * Plugin-injected filters may use react-intl `MessageDescriptor` labels so
 * they carry their own translations. The list view consumer resolves them to
 * plain strings (which is what the underlying `Filters.Filter` contract
 * expects) before rendering.
 */
export type InjectableListViewFilter = Omit<Filters.Filter, 'label' | 'operators'> & {
  label: string | MessageDescriptor;
  operators?: Array<{ value: string; label: string | MessageDescriptor }>;
};

/**
 * A header of the bulk publish modal table, passed through the `INJECT_COLUMN_IN_BULK_PUBLISH_TABLE`
 * hook. A header a plugin adds renders its cell with `cellFormatter`.
 */
export interface InjectableBulkPublishHeader {
  name: string;
  label: string | MessageDescriptor;
  cellFormatter?: (
    row: Document,
    header: InjectableBulkPublishHeader,
    /** The same meta as in the list view, so one formatter can serve both tables */
    meta: ListCellMeta
  ) => ReactNode;
}

export interface InjectBulkPublishColumnsArgs {
  displayedHeaders: InjectableBulkPublishHeader[];
  model: UID.ContentType;
}

export interface MutateSelectionLabelArgs {
  /** What the list shows, "{number} rows selected" unless a plugin changed it */
  label: ReactNode;
  /**
   * The selected rows of the list. They can come from several pages and be older than the list:
   * rely on `id`, `documentId` and `locale` only.
   */
  documents: Document[];
  model: UID.ContentType;
}

export const HOOKS = {
  /**
   * Hook that allows to mutate the displayed headers of the list view table
   * @constant
   * @type {string}
   */
  INJECT_COLUMN_IN_TABLE: 'Admin/CM/pages/ListView/inject-column-in-table',

  /**
   * Hook that allows to mutate the displayed filters of the list view
   * @constant
   * @type {string}
   */
  INJECT_LIST_VIEW_FILTERS: 'Admin/CM/pages/ListView/inject-in-filters',

  /**
   * Hook that allows to mutate the displayed headers of the CM's bulk publish modal table
   * Experimental: it can change in a minor release
   * @constant
   * @type {string}
   */
  INJECT_COLUMN_IN_BULK_PUBLISH_TABLE:
    'Admin/CM/pages/ListView/unstable_inject-column-in-bulk-publish',

  /**
   * Hook that allows to mutate the label of the CM's list view selection ("{number} rows selected")
   * Experimental: it can change in a minor release
   * @constant
   * @type {string}
   */
  MUTATE_SELECTION_LABEL: 'Admin/CM/pages/ListView/unstable_mutate-selection-label',

  /**
   * Hook that allows to mutate the CM's collection types links pre-set filters
   * @constant
   * @type {string}
   */
  MUTATE_COLLECTION_TYPES_LINKS: 'Admin/CM/pages/App/mutate-collection-types-links',

  /**
   * Hook that allows to mutate the CM's edit view layout
   * @constant
   * @type {string}
   */
  MUTATE_EDIT_VIEW_LAYOUT: 'Admin/CM/pages/EditView/mutate-edit-view-layout',

  /**
   * Hook that allows to mutate the CM's single types links pre-set filters
   * @constant
   * @type {string}
   */
  MUTATE_SINGLE_TYPES_LINKS: 'Admin/CM/pages/App/mutate-single-types-links',
};
