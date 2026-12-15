/**
 * This file keeps track of the exports from the CM plugin admin side.
 * When we move the CM plugin back to its package, we won't need this
 * but should still export the same things.
 */

export { buildValidParams } from './utils/api';

export { RelativeTime } from './components/RelativeTime';
export { DocumentStatus } from './pages/EditView/components/DocumentStatus';
export {
  useDocument as unstable_useDocument,
  useContentManagerContext as unstable_useContentManagerContext,
} from './hooks/useDocument';
export {
  isSharedI18nAttribute as unstable_isSharedI18nAttribute,
  useHasDefaultLocaleEntry as unstable_useHasDefaultLocaleEntry,
} from './hooks/useI18nFieldLock';
export { useDocumentActions as unstable_useDocumentActions } from './hooks/useDocumentActions';
export { useDocumentLayout as unstable_useDocumentLayout } from './hooks/useDocumentLayout';
export type {
  EditFieldLayout,
  EditLayout,
  ListCellMeta,
  ListFieldLayout,
  ListLayout,
} from './hooks/useDocumentLayout';
export type {
  InjectableListViewFilter,
  InjectableBulkPublishHeader as unstable_InjectableBulkPublishHeader,
  InjectBulkPublishColumnsArgs as unstable_InjectBulkPublishColumnsArgs,
  MutateSelectionLabelArgs as unstable_MutateSelectionLabelArgs,
} from './constants/hooks';
export * from './features/DocumentRBAC';
export { useI18nSharedFieldsLock as unstable_useI18nSharedFieldsLock } from './features/I18nSharedFieldsLock';
export type {
  EditViewContext,
  ListViewContext,
  BulkActionComponent,
  BulkActionComponentProps,
  BulkActionDescription,
  ContentManagerPlugin,
  DescriptionComponent,
  DescriptionReducer,
  PanelComponentProps,
  PanelComponent,
  PanelDescription,
  DocumentActionComponent,
  DocumentActionDescription,
  DocumentActionProps,
  HeaderActionComponent,
  HeaderActionDescription,
  HeaderActionProps,
} from './content-manager';
export type {
  RichTextBlocksStore,
  SelectorBlock,
  NonSelectorBlock,
} from './pages/EditView/components/FormInputs/BlocksInput/BlocksEditor';
