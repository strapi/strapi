// Must stay first: it patches yup's `.email()` before any module builds a schema.
import './utils/yupEmail';

/**
 * DO NOT REMOVE. This export is what's used to render the admin panel at all.
 * Without it === no admin panel.
 */
export * from './render';

import { StrapiAppPlugin } from './StrapiApp';

/**
 * components
 */
export { BackButton, type BackButtonProps } from './features/BackButton';
export * from './components/ConfirmDialog';
export * from './components/Context';
export * from './components/DescriptionComponentRenderer';
export * from './components/Filters';
export * from './components/Form';
export * from './components/UnsavedChangesModal';
export * from './components/FormInputs/Renderer';
export * from './components/PageHelpers';
export { LazyOutlet, type LazyOutletProps } from './components/LazyOutlet';
export * from './components/WidgetHelpers';
export * from './components/Pagination';
export * from './components/SearchInput';
export * from './components/Table';
export * from './components/ContentBox';
export * from './components/SubNav';
export * from './components/GradientBadge';
/**
 * The permissions editor, for a plugin that edits the permissions of its own roles.
 *
 * @experimental Public for now, but coupled to the admin's role editor and used by one plugin
 * (`@strapi/plugin-end-users`). Its props and exported types may change in a minor release.
 */
export {
  Permissions,
  type PermissionsAPI,
  type PermissionsProps,
  type PermissionsLayout,
  type PermissionsRow,
  type PermissionsTabId,
} from './pages/Settings/pages/Roles/components/Permissions';
export { SettingsListToolbarSelect as unstable_SettingsListToolbarSelect } from './components/SettingsListToolbarFilters';
export {
  ControlledPluginFormFields as unstable_PluginFormFields,
  type ControlledPluginFormFieldsProps as unstable_PluginFormFieldsProps,
} from './components/PluginFormFields';
export {
  MainNavMenu as unstable_MainNavMenu,
  type MainNavMenuProps as unstable_MainNavMenuProps,
} from './components/MainNav/NavMenus';
export {
  MainNavTint as unstable_MainNavTint,
  type MainNavTintProps as unstable_MainNavTintProps,
} from './components/MainNav/MainNav';
/** @internal */
export { SettingsListToolbarFilters } from './components/SettingsListToolbarFilters';

/** @internal */
export { tours } from './components/GuidedTour/Tours';
/** @internal */
export { useGuidedTour } from './components/GuidedTour/Context';
/** @internal */
export { GUIDED_TOUR_REQUIRED_ACTIONS } from './components/GuidedTour/utils/constants';

export {
  RESPONSIVE_DEFAULT_SPACING,
  HEIGHT_TOP_NAVIGATION,
  HEIGHT_TOP_NAVIGATION_MEDIUM,
  WIDTH_SIDE_NAVIGATION,
} from './constants/theme';

/**
 * Features
 */
export { useTracking, type TrackingEvent } from './features/Tracking';
export { useStrapiApp, type StrapiAppContextValue } from './features/StrapiApp';
export {
  useNotification,
  type NotificationsContextValue,
  type NotificationConfig,
  NotificationsProvider,
} from './features/Notifications';
export { useAppInfo, type AppInfoContextValue } from './features/AppInfo';
export { type Permission, getAdminUserId, useAuth, type AuthContextValue } from './features/Auth';
export { useHistory } from './features/BackButton';

/**
 * Hooks
 */
export { useInjectReducer } from './hooks/useInjectReducer';
export { useAPIErrorHandler } from './hooks/useAPIErrorHandler';
export {
  useQueryParams,
  deepEncodeQueryValues,
  withEncodedUserParams,
} from './hooks/useQueryParams';
export { useFetchClient } from './hooks/useFetchClient';
export { useFocusInputField } from './hooks/useFocusInputField';
export { useRBAC, type AllowedActions } from './hooks/useRBAC';
export { useClipboard } from './hooks/useClipboard';
export { useElementOnScreen } from './hooks/useElementOnScreen';
export { useDebounce } from './hooks/useDebounce';
export { useMediaQuery, useIsDesktop, useIsTablet, useIsMobile } from './hooks/useMediaQuery';
export { useDeviceType } from './hooks/useDeviceType';
export {
  usePersistentState,
  useScopedPersistentState,
  usePersistentStateScope,
} from './hooks/usePersistentState';
/** @internal */
export { useSettingsListPluginParams } from './hooks/useSettingsListExtensions';
/** @internal */
export { FormikPluginFormFields } from './components/PluginFormFields';
export { useClearAdminCache as unstable_useClearAdminCache } from './hooks/useClearAdminCache';
export { hasUnsavedChanges as unstable_hasUnsavedChanges } from './utils/unsavedChangesRegistry';
/** @internal */
export { usePluginListHeaders, usePluginToolbarFilters } from './hooks/usePluginListExtensions';
/** @internal */
export type { PluginListHeader, ResolvedPluginListHeader } from './hooks/usePluginListExtensions';
export { useAdminUsers } from './services/users';
export { useGetCountDocumentsQuery } from './services/homepage';

/**
 * Types
 */
export type { StrapiApp, InjectionZoneComponent } from './StrapiApp';
export type { Store } from './core/store/configure';
export type { Plugin, PluginConfig } from './core/apis/Plugin';
export type { MenuItem, StrapiAppSetting, StrapiAppSettingLink } from './core/apis/router';
export type {
  InjectSettingsListColumnsArgs as unstable_InjectSettingsListColumnsArgs,
  InjectSettingsListFiltersArgs as unstable_InjectSettingsListFiltersArgs,
  InjectableSettingsListFilter as unstable_InjectableSettingsListFilter,
  InjectableSettingsListHeader as unstable_InjectableSettingsListHeader,
  InjectableSettingsListToolbarFilter as unstable_InjectableSettingsListToolbarFilter,
  SettingsList as unstable_SettingsList,
  SettingsListRows as unstable_SettingsListRows,
  SettingsListToolbarFilterProps as unstable_SettingsListToolbarFilterProps,
} from './hooks/useSettingsListExtensions';
export type {
  SettingsListToolbarSelectOption as unstable_SettingsListToolbarSelectOption,
  SettingsListToolbarSelectProps as unstable_SettingsListToolbarSelectProps,
} from './components/SettingsListToolbarFilters';
export type {
  SanitizedAdminUser,
  AdminUser,
  SanitizedAdminRole,
  AdminRole,
  Entity,
  FieldContentSourceMap,
} from '../../shared/contracts/shared';
export type { RBACContext, RBACMiddleware } from './core/apis/rbac';
export type { WidgetWithUID as WidgetType, WidgetArgs } from './core/apis/Widgets';
export type {
  MainNavMenuArgs as unstable_MainNavMenuArgs,
  MainNavMenuComponentProps as unstable_MainNavMenuComponentProps,
  MainNavTintArgs as unstable_MainNavTintArgs,
} from './core/apis/MainNav';
export type {
  FormFieldsArgs as unstable_FormFieldsArgs,
  FormFieldsForm as unstable_FormFieldsForm,
  FormFieldsProps as unstable_FormFieldsProps,
} from './core/apis/FormFields';

/**
 * Utils
 */
export { translatedErrors } from './utils/translatedErrors';
export * from './utils/getFetchClient';
export * from './utils/baseQuery';
export * from './utils/rulesEngine';
export * from './utils/users';
export * from './services/api';
export type { CMAdminConfiguration } from './types/adminConfiguration';

/**
 * Components
 */
export { Layouts, type LayoutProps } from './components/Layouts/Layout';

export type PluginDefinition = StrapiAppPlugin;
