import { Images } from '@strapi/icons';

import pluginPkg from '../../package.json';

import { MediaLibraryPickerDialog } from './components/AssetPickerDialog/MediaLibraryPickerDialog';
import { EditorFileDropZone } from './components/EditorFileDropZone/EditorFileDropZone';
import { MediaLibraryInput } from './components/MediaLibraryInput/MediaLibraryInput';
import { UploadProgressDialog } from './components/UploadProgressDialog';
import { HOOKS, PERMISSIONS } from './constants';
import { MediaLibraryDialog } from './legacy/components/MediaLibraryDialog/MediaLibraryDialog';
import { MediaLibraryInput as LegacyMediaLibraryInput } from './legacy/components/MediaLibraryInput/MediaLibraryInput';
import { prefixPluginTranslations } from './legacy/utils/prefixPluginTranslations';
import { addItemBadge } from './pages/Assets/components/ItemBadges';
import { pluginId } from './pluginId';
import { uploadProgressReducer } from './store/uploadProgress';
import { getTranslationKey } from './utils/translations';

import type { MediaLibraryPickerDialogProps } from './components/AssetPickerDialog/MediaLibraryPickerDialog';
import type { EditorFileDropZoneProps } from './components/EditorFileDropZone/EditorFileDropZone';
import type { MediaLibraryInputProps } from './components/MediaLibraryInput/MediaLibraryInput';
import type { MediaLibraryDialogProps } from './legacy/components/MediaLibraryDialog/MediaLibraryDialog';
import type { MediaLibraryInputProps as LegacyMediaLibraryInputProps } from './legacy/components/MediaLibraryInput/MediaLibraryInput';
import type { StrapiApp } from '@strapi/admin/strapi-admin';
import type { Plugin } from '@strapi/types';

const name = pluginPkg.strapi.name;

const admin: Plugin.Config.AdminInput = {
  register(app: StrapiApp) {
    /**
     * Whichever Media Library is selected owns `plugins/upload` outright: the other is
     * not registered at all, so there is exactly one Media Library entry in the menu.
     *
     * The new one is the default; `useLegacyMediaLibrary` opts back out.
     */
    const isLegacyMediaLibrary = window.strapi.featureFlags.isEnabled('useLegacyMediaLibrary');

    // Created with either library, so a plugin's `registerHook` never throws. Only the current
    // Media Library page runs them.
    app.createHook(HOOKS.INJECT_COLUMN_IN_TABLE);
    app.createHook(HOOKS.INJECT_IN_FILTERS);

    app.addMenuLink({
      to: `plugins/${pluginId}`,
      icon: Images,
      intlLabel: {
        id: `${pluginId}.plugin.name`,
        defaultMessage: 'Media Library',
      },
      permissions: PERMISSIONS.main,
      Component: isLegacyMediaLibrary
        ? () => {
            return import('./legacy/pages/App/App').then((mod) => ({ default: mod.Upload }));
          }
        : () => {
            return import('./App').then((mod) => ({
              default: mod.MediaLibrary,
            }));
          },
      position: 4,
    });

    if (!isLegacyMediaLibrary) {
      app.addReducers({ uploadProgress: uploadProgressReducer });

      app.addComponents([
        {
          name: 'future-global::upload-progress',
          Component: UploadProgressDialog,
        },
        // Lets the Blocks editor take files dropped onto it. Not registered on the
        // legacy Media Library, which has no upload progress dialog to report to.
        {
          name: 'media-library-file-drop-zone',
          Component: EditorFileDropZone as React.FC<Partial<EditorFileDropZoneProps>>,
        },
      ]);
    }

    app.addSettingsLink('global', {
      id: 'media-library-settings',
      to: 'media-library',
      intlLabel: {
        id: getTranslationKey('plugin.name'),
        defaultMessage: 'Media Library',
      },
      Component() {
        return import('./pages/SettingsPage/SettingsPage').then((mod) => ({
          default: mod.ProtectedSettingsPage,
        }));
      },
      permissions: PERMISSIONS.settings,
    });

    /**
     * The media field follows the same switch as the menu link above: the
     * current input on the current Media Library, the legacy one when
     * `useLegacyMediaLibrary` opts back out.
     */
    app.addFields({
      type: 'media',
      Component: isLegacyMediaLibrary
        ? (LegacyMediaLibraryInput as React.FC<Partial<LegacyMediaLibraryInputProps>>)
        : (MediaLibraryInput as React.FC<Partial<MediaLibraryInputProps>>),
    });
    // The picker the Wysiwyg and Blocks editors insert images with.
    app.addComponents([
      {
        name: 'media-library',
        Component: isLegacyMediaLibrary
          ? (MediaLibraryDialog as React.FC<Partial<MediaLibraryDialogProps>>)
          : (MediaLibraryPickerDialog as React.FC<Partial<MediaLibraryPickerDialogProps>>),
      },
    ]);

    app.registerPlugin({
      id: pluginId,
      name,
      apis: { unstable_addItemBadge: addItemBadge },
    });
  },
  async registerTrads({ locales }: { locales: string[] }) {
    const importedTrads = await Promise.all(
      locales.map((locale) => {
        return import(`./translations/${locale}.json`)
          .then(({ default: data }) => {
            return {
              data: prefixPluginTranslations(data, pluginId),
              locale,
            };
          })
          .catch(() => {
            return {
              data: {},
              locale,
            };
          });
      })
    );

    return Promise.resolve(importedTrads);
  },
};

export type {
  InjectMediaLibraryColumnsArgs as unstable_InjectMediaLibraryColumnsArgs,
  InjectMediaLibraryFiltersArgs as unstable_InjectMediaLibraryFiltersArgs,
  MediaLibraryTableHeader as unstable_MediaLibraryTableHeader,
} from './pages/Assets/hooks/useListExtensions';
export type { MixedItem as unstable_MediaLibraryTableItem } from './pages/Assets/utils/mergeMixedList';
export type {
  ItemBadgeDescription as unstable_MediaLibraryItemBadgeDescription,
  ItemBadgeProps as unstable_MediaLibraryItemBadgeProps,
} from './pages/Assets/components/ItemBadges';
export type unstable_AddMediaLibraryItemBadge = typeof addItemBadge;

// eslint-disable-next-line import/no-default-export
export default admin;
