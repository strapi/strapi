import * as React from 'react';

import {
  Blocker,
  ConfirmDialog,
  Form,
  useClipboard,
  useField,
  useForm,
  useNotification,
  useQueryParams,
  useStrapiApp,
  unstable_PluginFormFields as PluginFormFields,
  withEncodedUserParams,
  getDisplayName,
  type FormHelpers,
} from '@strapi/admin/strapi-admin';
import {
  Alert,
  Box,
  Button,
  Dialog,
  Field,
  Flex,
  IconButton,
  Loader,
  SingleSelect,
  SingleSelectOption,
  TextInput,
  Tooltip,
  Typography,
  VisuallyHidden,
} from '@strapi/design-system';
import {
  ArrowLineRight,
  ArrowsCounterClockwise,
  Crop,
  Download,
  FileError,
  Link,
  Trash,
  WarningCircle,
} from '@strapi/icons';
import { useIntl } from 'react-intl';
import { styled } from 'styled-components';

import { Drawer } from '../../../../components/Drawer';
import { UploadTooLargeMessage } from '../../../../components/UploadTooLargeMessage';
import { ASSET_TYPES } from '../../../../enums';
import { useAIMetadataEnabled } from '../../../../hooks/useAIMetadataEnabled';
import { useApiErrorMessage } from '../../../../hooks/useApiErrorMessage';
import { useMediaLibraryPermissions } from '../../../../hooks/useMediaLibraryPermissions';
import { useTracking, MEDIA_LIBRARY_LOCATION } from '../../../../hooks/useTracking';
import { useUploadFileSilentlyMutation } from '../../../../services/api';
import {
  useDeleteAssetMutation,
  useGetAssetQuery,
  useReplaceAssetMutation,
  useUpdateAssetMutation,
} from '../../../../services/assets';
import { useGetAllFoldersQuery } from '../../../../services/folders';
import { downloadFile } from '../../../../utils/downloadFile';
import {
  formatBytes,
  getFileExtension,
  prefixFileUrlWithBackendUrl,
} from '../../../../utils/files';
import { getAssetIcon } from '../../../../utils/getAssetIcon';
import { getUploadTooLargeError } from '../../../../utils/getUploadTooLargeError';
import { splitPluginErrors } from '../../../../utils/splitPluginErrors';
import { getTranslationKey } from '../../../../utils/translations';
import { ASSET_DETAILS_TRIGGER_SELECTOR, ASSET_ITEM_CONTROL_SELECTOR } from '../../constants';
import { useFolderInfo } from '../../hooks/useFolderInfo';
import { ASSET_DETAILS_URL_PARAM, parseAssetDetailsId } from '../../hooks/useIsAssetDetailsOpen';
import { BusyOverlay } from '../BusyOverlay';
import { ReadOnlyIndicator } from '../ReadOnlyIndicator';

import { AssetCropEditor, CROP_EDITOR_SELECTOR } from './AssetCropEditor';
import { AssetPreview } from './AssetPreview';

import type {
  AssetWithPopulatedCreatedBy,
  FocalPoint,
} from '../../../../../../shared/contracts/files';

interface DrawerToast {
  type: 'success' | 'danger';
  message: React.ReactNode;
  /** Stays until dismissed instead of clearing after a few seconds. */
  persistent?: boolean;
}

/* -------------------------------------------------------------------------------------------------
 * DrawerNotifyContext — exposes the in-drawer toast setter so deep descendants
 * (footer action buttons) can report success/error without prop drilling.
 * -----------------------------------------------------------------------------------------------*/

type DrawerNotify = (toast: DrawerToast) => void;

export const DrawerNotifyContext = React.createContext<DrawerNotify | null>(null);

const useDrawerNotify = () => {
  const ctx = React.useContext(DrawerNotifyContext);
  if (!ctx) {
    throw new Error('useDrawerNotify must be used within AssetDetails');
  }
  return ctx;
};

/* -------------------------------------------------------------------------------------------------
 * AssetOperationsContext — drawer-scoped mutations + their pending state, so
 * leaf buttons (Delete, Replace) consume them without prop drilling and the
 * full-drawer busy overlay reads a single flag.
 * -----------------------------------------------------------------------------------------------*/

interface AssetOperations {
  replaceAsset: (file: globalThis.File) => Promise<void>;
  deleteAsset: () => Promise<void>;
  isReplacing: boolean;
  isDeleting: boolean;
}

export const AssetOperationsContext = React.createContext<AssetOperations | null>(null);

const useAssetOperation = () => {
  const ctx = React.useContext(AssetOperationsContext);
  if (!ctx) {
    throw new Error('useAssetOperation must be used within AssetDetails');
  }
  return ctx;
};

/* -------------------------------------------------------------------------------------------------
 * useAssetDetailsParam - read and write the open asset in URL ?{ASSET_DETAILS_URL_PARAM}={id}
 * -----------------------------------------------------------------------------------------------*/

export const useAssetDetailsParam = () => {
  const [{ query }, setQuery] = useQueryParams<{
    [ASSET_DETAILS_URL_PARAM]?: string;
    _q?: string;
  }>();

  const assetId = parseAssetDetailsId(query?.[ASSET_DETAILS_URL_PARAM]);

  // Closing is driven by removing the URL param (a navigation), so navigation
  // guards like <Blocker> can intercept it.
  const openDetails = React.useCallback(
    (id: number) => {
      setQuery(
        withEncodedUserParams(query, { [ASSET_DETAILS_URL_PARAM]: String(id) }),
        'push',
        true
      );
    },
    [query, setQuery]
  );

  const closeDetails = React.useCallback(() => {
    setQuery(withEncodedUserParams(query, { [ASSET_DETAILS_URL_PARAM]: undefined }), 'push', true);
  }, [query, setQuery]);

  return { assetId, openDetails, closeDetails };
};

/* -------------------------------------------------------------------------------------------------
 * useDrawerPresence - keep the drawer mounted through its slide-out
 * -----------------------------------------------------------------------------------------------*/

const useDrawerPresence = (assetId: number | null) => {
  const isVisible = assetId !== null;

  // `isMounted` stays true once opened and only flips false when the close
  // animation actually ends (see onCloseAnimationEnd), so the close duration
  // lives entirely in CSS — no JS timer. The last id is kept so the content
  // doesn't go blank mid-slide.
  const [isMounted, setIsMounted] = React.useState(isVisible);
  const displayAssetId = React.useRef<number | null>(assetId);

  React.useEffect(() => {
    if (assetId !== null) {
      displayAssetId.current = assetId;
      setIsMounted(true);
    }
  }, [assetId]);

  const onCloseAnimationEnd = React.useCallback(
    (event: React.AnimationEvent) => {
      // Ignore animations bubbling up from descendants, and the slide-in.
      if (event.target === event.currentTarget && !isVisible) {
        setIsMounted(false);
      }
    },
    [isVisible]
  );

  return {
    displayAssetId: isVisible ? assetId : displayAssetId.current,
    isVisible,
    shouldRender: isMounted,
    onCloseAnimationEnd,
  };
};

/* -------------------------------------------------------------------------------------------------
 * DetailItem
 * -----------------------------------------------------------------------------------------------*/

interface DetailItemProps {
  label: string;
  value: React.ReactNode;
}

const DetailItemContainer = styled(Flex)`
  flex: 0 0 calc(50% - ${({ theme }) => theme.spaces[2]});
`;

const DetailItem = ({ label, value }: DetailItemProps) => (
  <DetailItemContainer
    direction="column"
    justifyContent="flex-start"
    alignItems="flex-start"
    gap={1}
  >
    <Typography
      variant="sigma"
      textColor="neutral600"
      fontWeight="semiBold"
      textTransform="uppercase"
    >
      {label}
    </Typography>
    <Typography variant="pi" textColor="neutral700">
      {value ?? '-'}
    </Typography>
  </DetailItemContainer>
);

/* -------------------------------------------------------------------------------------------------
 * DetailField
 * -----------------------------------------------------------------------------------------------*/

/**
 * Make the asset details Form behave as a flex column inside Drawer.Body so
 * the scrollable area can grow while the footer stays pinned at the bottom.
 * The Form component from `@strapi/admin/strapi-admin` only forwards `width`
 * + `height` to its Box, so we target the rendered `<form>` element via a
 * styled-components descendant rule.
 */
const FormShell = styled(Box)`
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;

  > form {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    position: relative;
  }
`;

/**
 * In-drawer toast container
 */
const DrawerToastSlot = styled(Box)`
  position: absolute;
  top: ${({ theme }) => theme.spaces[2]};
  left: 50%;
  transform: translateX(-50%);
  z-index: 10;
  width: calc(100% - ${({ theme }) => theme.spaces[2]});
`;

/**
 * Map the drawer-scoped mutation flags to a single i18n message for the busy
 * overlay loader. Returns `null` when nothing is in flight.
 *
 * Exported for the unit test: the branch order only matters when two flags are
 * true at once, which the UI makes hard to stage through the rendered drawer
 * (each trigger disables itself while its own mutation runs).
 */
export const getBusyMessage = (state: {
  isDeleting: boolean;
  isReplacing: boolean;
  isCropCopying: boolean;
}): { id: string; defaultMessage: string } | null => {
  if (state.isDeleting) {
    return {
      id: getTranslationKey('asset-details.delete.loading'),
      defaultMessage: 'Deleting the file…',
    };
  }
  if (state.isCropCopying) {
    return {
      id: getTranslationKey('asset-details.crop.loading'),
      defaultMessage: 'Saving the copy…',
    };
  }
  if (state.isReplacing) {
    return {
      id: getTranslationKey('asset-details.replace.loading'),
      defaultMessage: 'Replacing the file…',
    };
  }
  return null;
};

const StyledWarning = styled(WarningCircle)`
  width: 1.6rem;
  height: 1.6rem;

  path {
    fill: ${({ theme }) => theme.colors.warning500};
  }
`;

interface DetailFieldProps {
  name: string;
  label: string;
  required?: boolean;
  disabled?: boolean;
}

const DetailField = ({ name, label, required, disabled }: DetailFieldProps) => {
  const { formatMessage } = useIntl();
  const field = useField<string>(name);
  const isSubmitting = useForm('DetailField', (state) => state.isSubmitting);

  // The input is controlled by local state (synchronous, cursor-safe) and the
  // form follows. This was needed when the form context echoed changes back
  // asynchronously: driving the input straight from `field.value` made React
  // rewrite the DOM value after the keystroke, which threw the cursor to the
  // end of the field. The form context now updates synchronously, but the
  // local state is kept as a safe default. The effect below only matters for
  // EXTERNAL value changes (discard/reset), where a cursor jump is fine
  // because the user isn't typing.
  const fieldValue = field.value ?? '';
  const [value, setValue] = React.useState(fieldValue);

  React.useEffect(() => {
    setValue(fieldValue);
  }, [fieldValue]);

  const emptyTooltipLabel = formatMessage(
    {
      id: getTranslationKey('asset-details.field.empty'),
      defaultMessage: '{label} is currently empty.',
    },
    { label }
  );

  return (
    <Field.Root name={name} required={required}>
      <Field.Label>{label}</Field.Label>
      <TextInput
        value={value}
        onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
          setValue(event.target.value);
          field.onChange(name, event.target.value);
        }}
        endAction={
          !value ? (
            <Tooltip label={emptyTooltipLabel}>
              <StyledWarning aria-label={emptyTooltipLabel} role="img" />
            </Tooltip>
          ) : undefined
        }
        type="text"
        disabled={isSubmitting || disabled}
      />
    </Field.Root>
  );
};

/* -------------------------------------------------------------------------------------------------
 * LocationField
 * -----------------------------------------------------------------------------------------------*/

interface LocationFieldProps {
  label: string;
  rootLabel: string;
  folders: Array<{ id: number; name: string; readOnly?: boolean }>;
  /** The saved folder of the file: listed even when read-only, so the select can show it */
  savedFolderId: number | null;
  disabled?: boolean;
}

const LocationField = ({
  label,
  rootLabel,
  folders,
  savedFolderId,
  disabled,
}: LocationFieldProps) => {
  const field = useField<number | null>('folder');
  const isSubmitting = useForm('LocationField', (state) => state.isSubmitting);

  return (
    <Field.Root name="folder" required>
      <Field.Label>{label}</Field.Label>
      {/* `null` is the canonical "root of the Media Library" value everywhere
          in the upload domain. The DS `SingleSelectOption.value` prop is typed
          `string | number`, so we use the empty string as a DOM-only sentinel
          for the root option and map it back to `null` on change. */}
      <SingleSelect
        value={field.value == null ? '' : String(field.value)}
        onChange={(value) => {
          const next = value === '' ? null : Number(value);
          field.onChange('folder', next);
        }}
        disabled={isSubmitting || disabled}
      >
        <SingleSelectOption value="">{rootLabel}</SingleSelectOption>
        {/* Nothing can be moved into a read-only folder; the one the file is in stays listed */}
        {folders
          .filter((folder) => !folder.readOnly || folder.id === savedFolderId)
          .map((folder) => (
            <SingleSelectOption key={folder.id} value={String(folder.id)}>
              {folder.name}
            </SingleSelectOption>
          ))}
      </SingleSelect>
    </Field.Root>
  );
};

/* -------------------------------------------------------------------------------------------------
 * DeleteAssetButton
 * -----------------------------------------------------------------------------------------------*/

const DeleteAssetButton = () => {
  const { formatMessage } = useIntl();
  const { deleteAsset, isDeleting } = useAssetOperation();
  const [isOpen, setIsOpen] = React.useState(false);

  const handleConfirm = async () => {
    await deleteAsset();
    setIsOpen(false);
  };

  const triggerLabel = formatMessage({
    id: getTranslationKey('asset-details.delete.trigger'),
    defaultMessage: 'Delete this file',
  });

  return (
    <Dialog.Root open={isOpen} onOpenChange={setIsOpen}>
      <Dialog.Trigger>
        <IconButton label={triggerLabel} variant="danger-light">
          <Trash />
        </IconButton>
      </Dialog.Trigger>
      <Dialog.Content>
        <Dialog.Header>
          {formatMessage({
            id: getTranslationKey('asset-details.delete.title'),
            defaultMessage: 'Delete this media file?',
          })}
        </Dialog.Header>
        <Dialog.Body
          icon={<WarningCircle width="24px" height="24px" fill="danger600" />}
          textAlign="center"
        >
          {formatMessage({
            id: getTranslationKey('asset-details.delete.description'),
            defaultMessage:
              'This file cannot be recovered once deleted. If it is currently in use, linked content will break and image containers will be empty.',
          })}
        </Dialog.Body>
        <Dialog.Footer>
          <Dialog.Cancel>
            <Button variant="tertiary" disabled={isDeleting} fullWidth>
              {formatMessage({ id: 'app.components.Button.cancel', defaultMessage: 'Cancel' })}
            </Button>
          </Dialog.Cancel>
          <Dialog.Action>
            <Button variant="danger-light" loading={isDeleting} onClick={handleConfirm} fullWidth>
              {formatMessage({ id: 'app.components.Button.confirm', defaultMessage: 'Confirm' })}
            </Button>
          </Dialog.Action>
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog.Root>
  );
};

/* -------------------------------------------------------------------------------------------------
 * CopyLinkButton — write the absolute asset URL to the clipboard.
 * -----------------------------------------------------------------------------------------------*/

interface CopyLinkButtonProps {
  asset: AssetWithPopulatedCreatedBy;
}

const CopyLinkButton = ({ asset }: CopyLinkButtonProps) => {
  const { formatMessage } = useIntl();
  const { copy } = useClipboard();
  const notify = useDrawerNotify();

  const handleCopy = async () => {
    const url = prefixFileUrlWithBackendUrl(asset.url);
    if (!url) return;
    const didCopy = await copy(url);
    notify({
      type: didCopy ? 'success' : 'danger',
      message: didCopy
        ? formatMessage({
            id: getTranslationKey('asset-details.copy-link.success'),
            defaultMessage: 'Link copied.',
          })
        : formatMessage({
            id: getTranslationKey('asset-details.copy-link.error'),
            defaultMessage: 'Failed to copy the link.',
          }),
    });
  };

  return (
    <IconButton
      label={formatMessage({
        id: getTranslationKey('asset-details.copy-link.trigger'),
        defaultMessage: 'Copy link',
      })}
      variant="tertiary"
      onClick={handleCopy}
    >
      <Link />
    </IconButton>
  );
};

/* -------------------------------------------------------------------------------------------------
 * DownloadAssetButton — fetch the file and trigger a browser download.
 * -----------------------------------------------------------------------------------------------*/

interface DownloadAssetButtonProps {
  asset: AssetWithPopulatedCreatedBy;
}

const DownloadAssetButton = ({ asset }: DownloadAssetButtonProps) => {
  const { formatMessage } = useIntl();
  const notify = useDrawerNotify();
  const [isDownloading, setIsDownloading] = React.useState(false);

  const handleDownload = async () => {
    const url = prefixFileUrlWithBackendUrl(asset.url);
    if (!url) return;
    setIsDownloading(true);
    try {
      await downloadFile(url, asset.name);
    } catch {
      notify({
        type: 'danger',
        message: formatMessage({
          id: getTranslationKey('asset-details.download.error'),
          defaultMessage: 'Failed to download the file.',
        }),
      });
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <IconButton
      label={formatMessage({
        id: getTranslationKey('asset-details.download.trigger'),
        defaultMessage: 'Download',
      })}
      variant="tertiary"
      onClick={handleDownload}
      disabled={isDownloading}
    >
      <Download />
    </IconButton>
  );
};

/* -------------------------------------------------------------------------------------------------
 * ReplaceAssetButton
 * -----------------------------------------------------------------------------------------------*/

interface ReplaceAssetButtonProps {
  /**
   * The asset's mime. Two jobs: the dialog only promises AI metadata when it
   * applies, and the file picker only offers files of the same type.
   */
  mime?: string | null;
}

const ReplaceAssetButton = ({ mime }: ReplaceAssetButtonProps) => {
  const { formatMessage } = useIntl();
  const { replaceAsset, isReplacing } = useAssetOperation();
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [isDialogOpen, setIsDialogOpen] = React.useState(false);
  const aiEnabled = useAIMetadataEnabled({ mime });

  const handleTriggerClick = () => {
    setIsDialogOpen(true);
  };

  const handleContinue = () => {
    // Confirm first, then open the native picker so the user only commits to
    // replacing after acknowledging the warning. The actual POST is delegated
    // to the parent (which owns the mutation + loading state).
    setIsDialogOpen(false);
    fileInputRef.current?.click();
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Reset the native input so the same file can be picked again later.
    event.target.value = '';
    if (!file) {
      return;
    }
    await replaceAsset(file);
  };

  return (
    <>
      <VisuallyHidden>
        <input
          ref={fileInputRef}
          type="file"
          accept={mime ?? ''}
          multiple={false}
          onChange={handleFileChange}
          aria-hidden
          tabIndex={-1}
        />
      </VisuallyHidden>
      <IconButton
        label={formatMessage({
          id: getTranslationKey('asset-details.replace.trigger'),
          defaultMessage: 'Replace this file',
        })}
        variant="tertiary"
        onClick={handleTriggerClick}
        disabled={isReplacing}
      >
        <ArrowsCounterClockwise />
      </IconButton>
      <Dialog.Root open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <Dialog.Content>
          <Dialog.Header>
            {formatMessage({
              id: getTranslationKey('asset-details.replace.title'),
              defaultMessage: 'Replace this media file?',
            })}
          </Dialog.Header>
          <Dialog.Body textAlign="center">
            <Flex direction="column" textAlign="center">
              <Typography variant="omega">
                {formatMessage({
                  id: getTranslationKey('asset-details.replace.description'),
                  defaultMessage: 'Current content will be permanently replaced.',
                })}
              </Typography>
              {aiEnabled ? (
                <Typography variant="omega">
                  {formatMessage({
                    id: getTranslationKey('asset-details.replace.description.ai'),
                    defaultMessage: 'AI will generate new metadata after upload.',
                  })}
                </Typography>
              ) : null}
            </Flex>
          </Dialog.Body>
          <Dialog.Footer>
            <Dialog.Cancel>
              <Button variant="tertiary" fullWidth>
                {formatMessage({ id: 'app.components.Button.cancel', defaultMessage: 'Cancel' })}
              </Button>
            </Dialog.Cancel>
            <Dialog.Action>
              <Button variant="secondary" onClick={handleContinue} fullWidth>
                {formatMessage({
                  id: getTranslationKey('asset-details.replace.continue'),
                  defaultMessage: 'Continue',
                })}
              </Button>
            </Dialog.Action>
          </Dialog.Footer>
        </Dialog.Content>
      </Dialog.Root>
    </>
  );
};

/* -------------------------------------------------------------------------------------------------
 * AssetImageActions - image-editing controls overlaid on the preview.
 *
 * Crop only. Replace used to sit here too, directly beneath it, which put a
 * file-level operation among the image-editing controls and read as if replacing
 * were a kind of editing. It now lives in the footer with its peers.
 * -----------------------------------------------------------------------------------------------*/

interface AssetImageActionsProps {
  onCrop?: () => void;
}

const AssetImageActions = ({ onCrop }: AssetImageActionsProps) => {
  const { formatMessage } = useIntl();
  const isSubmitting = useForm('AssetImageActions', (state) => state.isSubmitting);

  return (
    <Flex direction="column" gap={2}>
      <IconButton
        label={formatMessage({
          id: getTranslationKey('asset-details.crop.trigger'),
          defaultMessage: 'Crop',
        })}
        variant="tertiary"
        onClick={onCrop}
        disabled={isSubmitting || !onCrop}
      >
        <Crop />
      </IconButton>
    </Flex>
  );
};

/* -------------------------------------------------------------------------------------------------
 * AssetDetails
 * -----------------------------------------------------------------------------------------------*/

/**
 * Writes whether the form has unsaved edits into the drawer's ref. Only the
 * drawer's close handlers read it, so a ref rather than state: toggling dirty
 * doesn't re-render the drawer. A component, not a hook, because the form state
 * is only reachable inside <Form>'s render prop.
 */
const ReportUnsavedEdits = ({
  target,
  hasUnsavedEdits,
}: {
  target: React.MutableRefObject<boolean>;
  hasUnsavedEdits: boolean;
}) => {
  React.useLayoutEffect(() => {
    target.current = hasUnsavedEdits;

    return () => {
      target.current = false;
    };
  }, [target, hasUnsavedEdits]);

  return null;
};

interface AssetDetailsProps {
  asset: AssetWithPopulatedCreatedBy;
  closeDetails: () => void;
  /** Receives whether the form has unsaved edits. */
  hasUnsavedEditsRef?: React.MutableRefObject<boolean>;
  /** Guard unsaved edits with <Blocker>, for a drawer whose closing is a navigation. */
  guardNavigation?: boolean;
  /** After the asset was updated, replaced or cropped in place, with the server's copy. */
  onAssetChange?: (asset: AssetWithPopulatedCreatedBy) => void;
  /** After the asset was deleted from the library. */
  onAssetDelete?: (id: number) => void;
  /** `location` stamped on the tracking events, for analytics to tell hosts apart. */
  trackedLocation?: string;
}

interface AssetFormState {
  name: string;
  caption: string;
  alternativeText: string;
  folder: number | null;
  /** The values of the plugin fields, by plugin id. Undefined until a plugin sets one */
  plugins?: Record<string, unknown>;
}

/* -------------------------------------------------------------------------------------------------
 * AssetPluginFields
 * -----------------------------------------------------------------------------------------------*/

interface AssetPluginFieldsProps {
  assetId: number;
  disabled: boolean;
}

// TODO: try to use one shared plugin component for every host form (users, roles, tokens, releases, folders, files) (see PR #29230 review)
/**
 * The fields plugins add with the `upload-file` form. Each one gets the folder picked in Location,
 * which can change before save.
 */
const AssetPluginFields = ({ assetId, disabled }: AssetPluginFieldsProps) => {
  const values = useForm('AssetPluginFields', (state) => state.values) as AssetFormState;
  const errors = useForm('AssetPluginFields', (state) => state.errors) as {
    plugins?: Record<string, unknown>;
  };
  const isSubmitting = useForm('AssetPluginFields', (state) => state.isSubmitting);
  const onChange = useForm('AssetPluginFields', (state) => state.onChange);
  const setValues = useForm('AssetPluginFields', (state) => state.setValues);
  const setErrors = useForm('AssetPluginFields', (state) => state.setErrors);

  // Read when a value changes, so each plugin's onChange keeps one identity
  const valuesRef = React.useRef(values);
  valuesRef.current = values;
  const errorsRef = React.useRef(errors);
  errorsRef.current = errors;

  const handleChange = React.useCallback(
    (pluginId: string, value: unknown) => {
      if (value === undefined) {
        // No value, as before the plugin set one: the drawer is no longer changed by it
        const { plugins, ...coreValues } = valuesRef.current;
        const { [pluginId]: _removed, ...otherPlugins } = plugins ?? {};

        setValues(
          Object.keys(otherPlugins).length > 0
            ? { ...coreValues, plugins: otherPlugins }
            : coreValues
        );
      } else {
        onChange(`plugins.${pluginId}`, value);
      }

      // A new value clears the server error the field shows
      const { plugins: pluginErrors, ...otherErrors } = errorsRef.current;

      if (pluginErrors?.[pluginId] !== undefined) {
        const { [pluginId]: _cleared, ...otherPluginErrors } = pluginErrors;

        setErrors(
          Object.keys(otherPluginErrors).length > 0
            ? { ...otherErrors, plugins: otherPluginErrors }
            : otherErrors
        );
      }
    },
    [onChange, setValues, setErrors]
  );

  return (
    <PluginFormFields
      form="upload-file"
      values={values.plugins}
      errors={errors.plugins}
      onChange={handleChange}
      disabled={disabled || isSubmitting}
      entityId={assetId}
      parentFolderId={values.folder}
    />
  );
};

export const AssetDetails = ({
  asset,
  closeDetails,
  hasUnsavedEditsRef,
  guardNavigation = false,
  onAssetChange,
  onAssetDelete,
  trackedLocation = MEDIA_LIBRARY_LOCATION,
}: AssetDetailsProps) => {
  const { formatMessage, formatDate } = useIntl();
  const getErrorMessage = useApiErrorMessage();
  const {
    canCreate,
    canUpdate: canUpdateAny,
    canDownload,
    canCopyLink,
  } = useMediaLibraryPermissions();
  // A read-only file is seen but not changed, like everywhere else in the list
  const canUpdate = canUpdateAny && !asset.readOnly;
  const { data: folders = [] } = useGetAllFoldersQuery();
  const { toggleNotification } = useNotification();
  const [updateAsset] = useUpdateAssetMutation();
  const { trackUsage } = useTracking();
  const pluginFields = useStrapiApp('AssetDetails', (state) => state.formFields.get('upload-file'));
  const [replaceMutation, { isLoading: isReplacing }] = useReplaceAssetMutation();
  const [deleteMutation, { isLoading: isDeleting }] = useDeleteAssetMutation();
  const [uploadCroppedCopy, { isLoading: isCropCopying }] = useUploadFileSilentlyMutation();

  const [isCropOpen, setIsCropOpen] = React.useState(false);
  // Changes on a save that sent no plugin value, so the plugin fields mount again and load their
  // saved values: a plugin can change its value in `afterSave`. After a save with plugin values,
  // `resetForm` drops them, and that already mounts the fields again.
  const [saveCount, setSaveCount] = React.useState(0);

  // In-drawer toast slot
  const [drawerToast, setDrawerToast] = React.useState<DrawerToast | null>(null);
  React.useEffect(() => {
    if (!drawerToast || drawerToast.persistent) return;
    const timer = window.setTimeout(() => setDrawerToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [drawerToast]);
  React.useEffect(() => {
    setDrawerToast(null);
  }, [asset.id]);

  // Local alias matching the DrawerNotifyContext signature, so the drawer's
  // own handlers (replace, update) read like the consumers do.
  const notify = React.useCallback<DrawerNotify>((toast) => setDrawerToast(toast), []);

  const isImage = asset.mime?.includes(ASSET_TYPES.Image);

  // Stable until the asset changes: <Form> resets its values whenever this
  // object does, which on every render would throw away the baseline a save
  // sets and show the pre-save values until the refetch lands.
  const initialValues = React.useMemo<AssetFormState>(
    () => ({
      name: asset.name ?? '',
      caption: asset.caption ?? '',
      alternativeText: asset.alternativeText ?? '',
      folder:
        typeof asset.folder === 'object' && asset.folder !== null
          ? ((asset.folder as { id: number }).id ?? null)
          : ((asset.folder as number | null | undefined) ?? null),
    }),
    [asset.name, asset.caption, asset.alternativeText, asset.folder]
  );

  const handleSubmit = async (
    values: AssetFormState,
    { resetForm, setErrors }: FormHelpers<AssetFormState>
  ) => {
    const { plugins, ...coreValues } = values;
    const fileInfo = {
      name: values.name,
      caption: values.caption,
      alternativeText: values.alternativeText,
      folder: values.folder,
    };

    // Without a value from a plugin, the body stays as without plugins
    const res = await updateAsset({ id: asset.id, fileInfo, ...(plugins ? { plugins } : {}) });

    if ('error' in res) {
      const pluginErrors = splitPluginErrors(res.error, (pluginId) =>
        pluginFields.some((field) => field.pluginId === pluginId)
      );

      // A plugin's error shows under its field. One from a plugin without a field shows in the toast
      if (pluginErrors?.onFields) {
        setErrors({ plugins: pluginErrors.onFields });
      }

      if (!pluginErrors?.onFields || pluginErrors.otherMessage) {
        notify({
          type: 'danger',
          message:
            pluginErrors?.otherMessage ??
            getErrorMessage(
              res.error,
              formatMessage({
                id: getTranslationKey('asset-details.update.error'),
                defaultMessage: 'Failed to update the file.',
              })
            ),
        });
      }
      return;
    }

    // What was saved is the new baseline. Otherwise the form stays "modified"
    // until the refetched asset resets it, and closing in that gap asks about
    // edits that are already saved.
    resetForm(coreValues);

    if (!plugins) {
      setSaveCount((count) => count + 1);
    }
    onAssetChange?.(res.data);

    trackUsage('didEditMediaLibraryElements', {
      location: trackedLocation,
      // Legacy sends the mime top-level type (image/video/audio/application…).
      type: asset.mime?.split('/')[0],
      changeLocation: values.folder !== initialValues.folder,
    });

    notify({
      type: 'success',
      message: formatMessage({
        id: getTranslationKey('asset-details.update.success'),
        defaultMessage: 'File updated',
      }),
    });
  };

  const { title: folderName, isReadOnly: isFolderReadOnly } = useFolderInfo(initialValues.folder);

  // Owns the replace upload so isReplacing can drive the busy overlay.
  const handleReplace = React.useCallback(
    async (file: globalThis.File) => {
      const res = await replaceMutation({ id: asset.id, file, fileInfo: { name: asset.name } });
      if ('error' in res) {
        const tooLarge = getUploadTooLargeError(res.error);
        if (tooLarge) {
          notify({
            type: 'danger',
            message: <UploadTooLargeMessage error={tooLarge} />,
            persistent: true,
          });
          return;
        }
        notify({
          type: 'danger',
          message: getErrorMessage(
            res.error,
            formatMessage({
              id: getTranslationKey('asset-details.replace.error'),
              defaultMessage: 'Failed to replace the file.',
            })
          ),
        });
        return;
      }
      onAssetChange?.(res.data);
      trackUsage('didReplaceMedia', { location: trackedLocation });
      notify({
        type: 'success',
        message: formatMessage({
          id: getTranslationKey('asset-details.replace.success'),
          defaultMessage: 'File replaced.',
        }),
      });
    },
    [
      asset.id,
      asset.name,
      formatMessage,
      getErrorMessage,
      notify,
      onAssetChange,
      replaceMutation,
      trackedLocation,
      trackUsage,
    ]
  );

  // Owns the delete: on error notify in-drawer (drawer stays), on success fire
  // a persistent global notification then close the drawer.
  const handleDelete = React.useCallback(async () => {
    const res = await deleteMutation(asset.id);
    if ('error' in res) {
      notify({
        type: 'danger',
        message: getErrorMessage(
          res.error,
          formatMessage({
            id: getTranslationKey('asset-details.delete.error'),
            defaultMessage: 'Failed to delete the asset.',
          })
        ),
      });
      return;
    }
    toggleNotification({
      type: 'success',
      message: formatMessage(
        {
          id: getTranslationKey('asset-details.delete.success'),
          defaultMessage: '1 element have been deleted from {folderName}',
        },
        { folderName }
      ),
    });
    onAssetDelete?.(asset.id);
    closeDetails();
  }, [
    asset.id,
    closeDetails,
    deleteMutation,
    folderName,
    formatMessage,
    getErrorMessage,
    notify,
    onAssetDelete,
    toggleNotification,
  ]);

  const notifyCropError = (error?: unknown) => {
    notify({
      type: 'danger',
      message: getErrorMessage(
        error,
        formatMessage({
          id: getTranslationKey('asset-details.crop.error'),
          defaultMessage: 'Failed to update the file.',
        })
      ),
    });
  };

  // Apply: replace the original binary with the cropped file + focal point.
  // Close the editor first so the drawer's busy overlay is visible while the
  // mutation runs (the editor renders in a Portal above the drawer).
  const handleCropApply = async (file: globalThis.File, focalPoint: FocalPoint) => {
    setIsCropOpen(false);
    const res = await replaceMutation({
      id: asset.id,
      file,
      fileInfo: { focalPoint },
    });
    if ('error' in res) {
      notifyCropError(res.error);
      return;
    }
    onAssetChange?.(res.data);
    trackUsage('didCropFile', { location: trackedLocation, duplicatedFile: false });
    notify({
      type: 'success',
      message: formatMessage({
        id: getTranslationKey('asset-details.crop.success'),
        defaultMessage: 'File updated',
      }),
    });
  };

  // Save as copy: upload the cropped file as a new asset in the same folder.
  // The original is untouched, so `onAssetChange` stays silent.
  const handleCropSaveAsCopy = async (file: globalThis.File, focalPoint: FocalPoint) => {
    setIsCropOpen(false);
    // Silent single-file upload (no global progress dialog). Carry over the
    // source asset's caption/alt so the copy keeps its metadata.
    const res = await uploadCroppedCopy({
      file,
      fileInfo: {
        name: asset.name,
        caption: asset.caption ?? '',
        alternativeText: asset.alternativeText ?? '',
        folder: initialValues.folder,
        focalPoint,
        copyOf: asset.id,
      },
    });
    if ('error' in res) {
      notifyCropError(res.error);
      return;
    }
    trackUsage('didCropFile', { location: trackedLocation, duplicatedFile: true });
    notify({
      type: 'success',
      message: formatMessage({
        id: getTranslationKey('asset-details.crop.copy-success'),
        defaultMessage: 'Copy created.',
      }),
    });
  };

  const operations = React.useMemo<AssetOperations>(
    () => ({
      replaceAsset: handleReplace,
      deleteAsset: handleDelete,
      isReplacing,
      isDeleting,
    }),
    [handleReplace, handleDelete, isReplacing, isDeleting]
  );

  return (
    // `key={asset.id}` resets the form when the drawer switches to a different
    // asset so cached values from the previous asset don't bleed in.
    <DrawerNotifyContext.Provider value={notify}>
      <AssetOperationsContext.Provider value={operations}>
        <FormShell>
          <Form key={asset.id} method="POST" initialValues={initialValues} onSubmit={handleSubmit}>
            {({ modified, isSubmitting, values, resetForm }) => {
              const nameIsEmpty = ((values as AssetFormState).name ?? '').trim() === '';
              const busyMessage = getBusyMessage({ isDeleting, isReplacing, isCropCopying });
              return (
                <>
                  {/* With `guardNavigation`, every close path (X button, ESC, route
                change, browser back) is a navigation, so <Blocker> intercepts it
                when the form is dirty. `onProceed` resets the form so the held
                navigation can complete. Lives inside <Form> so it can read the
                form context. Without it, the drawer asks on its own close paths. */}
                  {guardNavigation ? (
                    <Blocker onProceed={resetForm} />
                  ) : hasUnsavedEditsRef ? (
                    <ReportUnsavedEdits
                      target={hasUnsavedEditsRef}
                      hasUnsavedEdits={modified && !isSubmitting}
                    />
                  ) : null}
                  {isCropOpen && isImage ? (
                    <AssetCropEditor
                      asset={asset}
                      onClose={() => setIsCropOpen(false)}
                      onApply={handleCropApply}
                      onSaveAsCopy={handleCropSaveAsCopy}
                      canSaveAsCopy={canCreate && !isFolderReadOnly}
                    />
                  ) : null}
                  {busyMessage ? <BusyOverlay>{formatMessage(busyMessage)}</BusyOverlay> : null}
                  {drawerToast ? (
                    <DrawerToastSlot>
                      <Alert
                        variant={drawerToast.type === 'success' ? 'success' : 'danger'}
                        closeLabel={formatMessage({ id: 'global.close', defaultMessage: 'Close' })}
                        onClose={() => setDrawerToast(null)}
                      >
                        {drawerToast.message}
                      </Alert>
                    </DrawerToastSlot>
                  ) : null}
                  <Drawer.ScrollableContent>
                    <AssetPreview
                      asset={asset}
                      actions={
                        isImage && canUpdate ? (
                          <AssetImageActions onCrop={() => setIsCropOpen(true)} />
                        ) : null
                      }
                    />
                    <Flex
                      direction="column"
                      alignItems="stretch"
                      gap={4}
                      paddingTop={4}
                      paddingBottom={4}
                      paddingLeft={5}
                      paddingRight={5}
                    >
                      {/* In plain text, not only in the lock's tooltip: keyboard and touch
                          users read it too, and it says why the fields below are disabled */}
                      {asset.readOnly ? (
                        <Typography
                          variant="pi"
                          textColor="neutral600"
                          data-testid="asset-read-only-reason"
                        >
                          {asset.readOnlyReason ||
                            formatMessage({
                              id: getTranslationKey('asset-details.read-only'),
                              defaultMessage: 'This file is read-only.',
                            })}
                        </Typography>
                      ) : null}
                      <Typography variant="beta" fontWeight="semiBold" tag="h3">
                        {formatMessage({
                          id: getTranslationKey('asset-details.fileInfo'),
                          defaultMessage: 'File info',
                        })}
                      </Typography>
                      <Flex
                        wrap="wrap"
                        gap={4}
                        background="neutral100"
                        paddingTop={4}
                        paddingBottom={4}
                        paddingLeft={6}
                        paddingRight={6}
                        alignItems="flex-start"
                      >
                        <DetailItem
                          label={formatMessage({
                            id: getTranslationKey('asset-details.creationDate'),
                            defaultMessage: 'Creation date',
                          })}
                          value={
                            asset.createdAt
                              ? formatDate(new Date(asset.createdAt), {
                                  dateStyle: 'long',
                                  timeStyle: 'short',
                                })
                              : null
                          }
                        />
                        <DetailItem
                          label={formatMessage({
                            id: getTranslationKey('asset-details.lastUpdated'),
                            defaultMessage: 'Last updated',
                          })}
                          value={
                            asset.updatedAt
                              ? formatDate(new Date(asset.updatedAt), {
                                  dateStyle: 'long',
                                  timeStyle: 'short',
                                })
                              : null
                          }
                        />
                        <DetailItem
                          label={formatMessage({
                            id: getTranslationKey('asset-details.createdBy'),
                            defaultMessage: 'Created by',
                          })}
                          value={
                            asset.createdBy
                              ? (getDisplayName({
                                  firstname: asset.createdBy.firstname ?? undefined,
                                  lastname: asset.createdBy.lastname ?? undefined,
                                  username: asset.createdBy.username ?? undefined,
                                  email: asset.createdBy.email ?? undefined,
                                }) ?? '-')
                              : null
                          }
                        />
                        <DetailItem
                          label={formatMessage({
                            id: getTranslationKey('asset-details.size'),
                            defaultMessage: 'Size',
                          })}
                          value={asset.size ? formatBytes(asset.size, 1) : null}
                        />
                        {isImage && (asset.width != null || asset.height != null) && (
                          <DetailItem
                            label={formatMessage({
                              id: getTranslationKey('asset-details.dimensions'),
                              defaultMessage: 'Dimensions',
                            })}
                            value={
                              asset.width != null && asset.height != null
                                ? `${asset.width} × ${asset.height}`
                                : null
                            }
                          />
                        )}
                        <DetailItem
                          label={formatMessage({
                            id: getTranslationKey('asset-details.extension'),
                            defaultMessage: 'Extension',
                          })}
                          value={getFileExtension(asset.ext)}
                        />
                        <DetailItem
                          label={formatMessage({
                            id: getTranslationKey('asset-details.assetId'),
                            defaultMessage: 'Asset ID',
                          })}
                          value={String(asset.id)}
                        />
                      </Flex>
                      <DetailField
                        name="name"
                        label={formatMessage({
                          id: getTranslationKey('asset-details.fileName'),
                          defaultMessage: 'File name',
                        })}
                        required
                        disabled={!canUpdate}
                      />
                      <LocationField
                        label={formatMessage({
                          id: getTranslationKey('asset-details.location'),
                          defaultMessage: 'Location',
                        })}
                        rootLabel={formatMessage({
                          id: getTranslationKey('plugin.home'),
                          defaultMessage: 'Home',
                        })}
                        folders={folders}
                        savedFolderId={initialValues.folder}
                        disabled={!canUpdate}
                      />
                      {/* Caption and alternative text apply to every file type
                          (matches the legacy Media Library), not images only. */}
                      <DetailField
                        name="caption"
                        label={formatMessage({
                          id: getTranslationKey('asset-details.caption'),
                          defaultMessage: 'Caption',
                        })}
                        disabled={!canUpdate}
                      />
                      <DetailField
                        name="alternativeText"
                        label={formatMessage({
                          id: getTranslationKey('asset-details.alternativeText'),
                          defaultMessage: 'Alternative text',
                        })}
                        disabled={!canUpdate}
                      />
                      <AssetPluginFields key={saveCount} assetId={asset.id} disabled={!canUpdate} />
                    </Flex>
                  </Drawer.ScrollableContent>
                  {/* Every footer action is permission-gated — when none survive,
                      drop the whole bar instead of showing an empty strip. */}
                  {(canUpdate || canCopyLink || canDownload) && (
                    <Flex
                      justifyContent="space-between"
                      alignItems="center"
                      gap={2}
                      padding={3}
                      borderColor="neutral150"
                      borderStyle="solid"
                      borderWidth="1px 0 0 0"
                      background="neutral0"
                    >
                      <Flex gap={2}>
                        {canUpdate && <DeleteAssetButton />}
                        {canCopyLink && <CopyLinkButton asset={asset} />}
                        {canDownload && <DownloadAssetButton asset={asset} />}
                        {canUpdate && <ReplaceAssetButton mime={asset.mime} />}
                      </Flex>
                      {canUpdate && (
                        <Button
                          type="submit"
                          variant="default"
                          loading={isSubmitting}
                          // The update route saves a blank name, so this is the only guard against an empty or whitespace name.
                          disabled={!modified || isSubmitting || nameIsEmpty}
                        >
                          {formatMessage({
                            id: getTranslationKey('asset-details.save'),
                            defaultMessage: 'Save changes',
                          })}
                        </Button>
                      )}
                    </Flex>
                  )}
                </>
              );
            }}
          </Form>
        </FormShell>
      </AssetOperationsContext.Provider>
    </DrawerNotifyContext.Provider>
  );
};

/* -------------------------------------------------------------------------------------------------
 * DrawerHeader
 * -----------------------------------------------------------------------------------------------*/

/**
 * The icon's size lives in SVG attributes, which flex is free to override, so a
 * long asset name would squash it. Matches the grid and table rows, where the
 * file-type icon is shrink-proof and the name is what truncates.
 */
const HeaderIcon = styled(Flex)`
  flex-shrink: 0;
`;

const HeaderTitle = styled(Typography)`
  min-width: 0;
`;

interface DrawerHeaderProps {
  asset: AssetWithPopulatedCreatedBy;
  closeDetails: () => void;
}

const DrawerHeader = ({ asset, closeDetails }: DrawerHeaderProps) => {
  const DocIcon = asset ? getAssetIcon(asset.mime, asset.ext) : FileError;
  return (
    <Flex
      gap={2}
      paddingLeft={5}
      paddingTop={3}
      paddingBottom={3}
      paddingRight={3}
      borderColor="neutral150"
      borderStyle="solid"
      borderWidth="0 0 1px 0"
    >
      <HeaderIcon>
        <DocIcon width={20} height={20} />
      </HeaderIcon>
      <Drawer.Title asChild>
        <HeaderTitle variant="omega" fontWeight="semiBold" overflow="hidden" ellipsis tag="h2">
          {asset.name}
        </HeaderTitle>
      </Drawer.Title>
      <ReadOnlyIndicator readOnly={asset.readOnly} reason={asset.readOnlyReason} />
      <Box marginLeft="auto">
        <Drawer.CloseButton onClose={closeDetails}>
          <ArrowLineRight />
        </Drawer.CloseButton>
      </Box>
    </Flex>
  );
};

/* -------------------------------------------------------------------------------------------------
 * DrawerContent
 * -----------------------------------------------------------------------------------------------*/

interface DrawerContentProps {
  assetId: number;
  /** Closes, asking first when there are unsaved edits. */
  requestClose: () => void;
  /** Closes unconditionally, for when the asset itself is gone. */
  closeDetails: () => void;
  hasUnsavedEditsRef: React.MutableRefObject<boolean>;
  guardNavigation: boolean;
  onAssetChange?: (asset: AssetWithPopulatedCreatedBy) => void;
  onAssetDelete?: (id: number) => void;
  trackedLocation?: string;
}

const DrawerContent = ({
  assetId,
  requestClose,
  closeDetails,
  hasUnsavedEditsRef,
  guardNavigation,
  onAssetChange,
  onAssetDelete,
  trackedLocation,
}: DrawerContentProps) => {
  const { formatMessage } = useIntl();
  const {
    data: asset,
    isLoading,
    error,
  } = useGetAssetQuery(assetId, {
    refetchOnMountOrArgChange: false,
    refetchOnReconnect: false,
    refetchOnFocus: false,
  });

  if (isLoading) {
    return (
      <Flex justifyContent="center" padding={8}>
        <Loader>{formatMessage({ id: 'app.loading', defaultMessage: 'Loading...' })}</Loader>
      </Flex>
    );
  }

  if (error || !asset) {
    return (
      <Flex direction="column" alignItems="stretch" gap={4} padding={4}>
        <Alert
          variant="danger"
          closeLabel={formatMessage({ id: 'global.close', defaultMessage: 'Close' })}
          onClose={requestClose}
        >
          {formatMessage({
            id: getTranslationKey('asset-details.error'),
            defaultMessage: 'Failed to load file details.',
          })}
        </Alert>
      </Flex>
    );
  }

  return (
    <>
      <DrawerHeader asset={asset} closeDetails={requestClose} />
      <AssetDetails
        asset={asset}
        closeDetails={closeDetails}
        hasUnsavedEditsRef={hasUnsavedEditsRef}
        guardNavigation={guardNavigation}
        onAssetChange={onAssetChange}
        onAssetDelete={onAssetDelete}
        trackedLocation={trackedLocation}
      />
    </>
  );
};

/* -------------------------------------------------------------------------------------------------
 * AssetDetailsDrawer
 * -----------------------------------------------------------------------------------------------*/

/**
 * Whether a pointer press outside the panel should leave the drawer open.
 *
 * Anywhere on the page behind dismisses it, controls included. Two exceptions,
 * neither of which is "the user meant to stay": the part of an asset's card or
 * row whose `click` switches the drawer rather than closing it — not its own
 * checkbox or actions menu, which act on the item; and a panel already closing,
 * which `forceMount` keeps listening through its animation, where dismissing
 * again would re-trigger the unsaved-changes guard for nothing.
 */
const shouldKeepDrawerOpen = (
  event: { target: EventTarget | null; detail: { originalEvent: { button: number } } },
  isVisible: boolean
) => {
  if (!isVisible) {
    return true;
  }

  // Radix's dismisser fires on any `pointerdown`, secondary buttons included. A
  // right-click is contextual, and with the create menu on the background one
  // press would otherwise both close this and open that.
  if (event.detail.originalEvent.button !== 0) {
    return true;
  }

  if (!(event.target instanceof Element)) {
    return false;
  }

  // The card's own controls — its checkbox, its actions menu — act on the item
  // and stop the card's click, so no switch follows and the press dismisses.
  return (
    event.target.closest(ASSET_DETAILS_TRIGGER_SELECTOR) !== null &&
    event.target.closest(ASSET_ITEM_CONTROL_SELECTOR) === null
  );
};

interface AssetDetailsDrawerProps {
  /** The asset to show, or `null` to close the drawer. */
  assetId: number | null;
  onClose: () => void;
  /**
   * Guard unsaved edits with <Blocker> instead of the drawer's own confirmation.
   * Only for a drawer whose closing is itself a navigation, which <Blocker> then
   * covers along with route changes and browser history. Not for a host that
   * has its own <Blocker>: react-router allows one per page.
   */
  guardNavigation?: boolean;
  /**
   * After the asset was updated, replaced or cropped in place, with the server's
   * copy, so a host holding the asset (e.g. a form field) can stay in sync.
   */
  onAssetChange?: (asset: AssetWithPopulatedCreatedBy) => void;
  /** After the asset was deleted from the library, just before the drawer closes. */
  onAssetDelete?: (id: number) => void;
  /**
   * `location` stamped on the tracking events, for analytics to tell hosts
   * apart. Defaults to the Media Library page's.
   */
  trackedLocation?: string;
}

export const AssetDetailsDrawer = ({
  assetId,
  onClose,
  guardNavigation = false,
  onAssetChange,
  onAssetDelete,
  trackedLocation,
}: AssetDetailsDrawerProps) => {
  const { formatMessage } = useIntl();
  const { displayAssetId, isVisible, shouldRender, onCloseAnimationEnd } =
    useDrawerPresence(assetId);

  const hasUnsavedEditsRef = React.useRef(false);
  const [isConfirmingClose, setIsConfirmingClose] = React.useState(false);
  // Where focus was when the drawer opened — the card or the field's edit
  // button — so closing can hand it back instead of dropping it on <body>.
  const returnFocusRef = React.useRef<HTMLElement | null>(null);

  const requestClose = React.useCallback(() => {
    if (hasUnsavedEditsRef.current) {
      setIsConfirmingClose(true);
      return;
    }
    onClose();
  }, [onClose]);

  if (!shouldRender || displayAssetId === null) {
    return null;
  }

  return (
    <Drawer.Root isVisible={isVisible} onClose={requestClose}>
      {/* Wrapper div required: Dialog.Portal uses asChild and merges ref onto each child.
          VisuallyHidden does not forward refs, so we wrap it in a div that can receive the ref. */}
      <div>
        <VisuallyHidden>
          <Drawer.Title>
            {formatMessage({
              id: getTranslationKey('asset-details.title'),
              defaultMessage: 'File details',
            })}
          </Drawer.Title>
          <Drawer.Description>
            {formatMessage({
              id: getTranslationKey('asset-details.description'),
              defaultMessage: 'Displays file information and metadata',
            })}
          </Drawer.Description>
        </VisuallyHidden>
      </div>
      <Drawer.Body
        animationDirection="left"
        width="41.6rem"
        // dvh, not vh: the drawer is anchored to the bottom, so with 100vh on
        // mobile (where the URL bar shrinks the visual viewport below 100vh)
        // the top of the drawer — header, title, close button — is pushed
        // off-screen. dvh tracks the actual visible height.
        height="100dvh"
        onAnimationEnd={onCloseAnimationEnd}
        // Runs before focus moves in, so this is still the element that opened it.
        onOpenAutoFocus={() => {
          returnFocusRef.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        // By now the panel is gone: focus is on <body> unless the user moved it
        // somewhere — a press on another control dismissed the drawer — and that
        // choice wins.
        onCloseAutoFocus={(event) => {
          const target = returnFocusRef.current;
          const active = document.activeElement;
          if (target?.isConnected && (active === null || active === document.body)) {
            event.preventDefault();
            target.focus();
          }
        }}
        // Opt in to dismiss-on-outside-click; it goes through `requestClose`,
        // like the header's close button, so unsaved edits are still guarded.
        onPointerDownOutside={(event) => {
          if (shouldKeepDrawerOpen(event, isVisible)) {
            event.preventDefault();
          }
        }}
        // The crop editor takes Escape for itself: it closes the editor, not the drawer
        onEscapeKeyDown={(event) => {
          if (event.target instanceof Element && event.target.closest(CROP_EDITOR_SELECTOR)) {
            event.preventDefault();
          }
        }}
      >
        <DrawerContent
          assetId={displayAssetId}
          requestClose={requestClose}
          closeDetails={onClose}
          hasUnsavedEditsRef={hasUnsavedEditsRef}
          guardNavigation={guardNavigation}
          onAssetChange={onAssetChange}
          onAssetDelete={onAssetDelete}
          trackedLocation={trackedLocation}
        />
        {/* Rendered from inside the panel so Radix counts presses on it as
            inside, and the drawer stays put while it is open. The edits go
            with the form, which unmounts once the drawer has closed. */}
        <Dialog.Root open={isConfirmingClose} onOpenChange={setIsConfirmingClose}>
          <ConfirmDialog onConfirm={onClose} variant="danger">
            {formatMessage({
              id: getTranslationKey('asset-details.unsaved.confirm'),
              defaultMessage:
                "You have unsaved changes, are you sure you want to close this file's details? Your changes will be lost.",
            })}
          </ConfirmDialog>
        </Dialog.Root>
      </Drawer.Body>
    </Drawer.Root>
  );
};

/**
 * The drawer bound to the URL's `?assetId=`, as the Media Library page uses it:
 * linkable, survives a refresh, and closing is a navigation.
 */
export const AssetDetailsDrawerFromUrl = () => {
  const { assetId, closeDetails } = useAssetDetailsParam();

  return <AssetDetailsDrawer assetId={assetId} onClose={closeDetails} guardNavigation />;
};
