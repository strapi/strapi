import { useCallback, useEffect, useRef, useState } from 'react';

import {
  UnsavedChangesModal,
  unstable_PluginFormFields as PluginFormFields,
  useNotification,
  useStrapiApp,
} from '@strapi/admin/strapi-admin';
import { Button, Field, Flex, Modal, TextInput } from '@strapi/design-system';
import set from 'lodash/set';
import { useIntl } from 'react-intl';
import { styled } from 'styled-components';

import { useTracking, MEDIA_LIBRARY_LOCATION } from '../../../hooks/useTracking';
import { useCreateFolderMutation, useUpdateFolderMutation } from '../../../services/folders';
import { getTranslationKey } from '../../../utils/translations';

interface FolderFormDialogBaseProps {
  open: boolean;
  onClose: () => void;
  /** Sent as `parent`. Create: the folder being created in. Rename: the folder's existing parent. */
  parentFolderId: number | null;
}

type FolderFormDialogProps = FolderFormDialogBaseProps &
  (
    | { mode: 'create'; parentFolderName: string }
    | { mode: 'rename'; folderId: number; initialName: string }
  );

type PluginValues = Record<string, unknown>;

interface ApiError {
  message?: string;
  details?: { errors?: Array<{ path?: unknown; message?: unknown }> };
}

/** The server's errors on plugin values, at `plugins.<pluginId>`, by plugin id */
const getPluginErrors = (error: ApiError): Record<string, unknown> | undefined => {
  const pluginErrors: Record<string, unknown> = {};

  for (const { path, message } of error?.details?.errors ?? []) {
    if (Array.isArray(path) && path[0] === 'plugins' && typeof path[1] === 'string') {
      const [, pluginId, ...fieldPath] = path.map(String);

      if (fieldPath.length === 0) {
        pluginErrors[pluginId] = message;
      } else {
        set(pluginErrors, [pluginId, ...fieldPath], message);
      }
    }
  }

  return Object.keys(pluginErrors).length > 0 ? pluginErrors : undefined;
};

const StyledModalContent = styled(Modal.Content)`
  max-width: 51.6rem;
`;

export const FolderFormDialog = (props: FolderFormDialogProps) => {
  const { open, parentFolderId, onClose, mode } = props;
  const initialName = props.mode === 'rename' ? props.initialName : '';

  const { formatMessage } = useIntl();
  const { toggleNotification } = useNotification();
  const { trackUsage } = useTracking();
  const [name, setName] = useState(initialName);
  const [fieldError, setFieldError] = useState<string | undefined>();
  // Undefined until a plugin sets a value: without plugins, the body stays `{ name, parent }`
  const [pluginValues, setPluginValues] = useState<PluginValues | undefined>();
  const [pluginErrors, setPluginErrors] = useState<Record<string, unknown> | undefined>();
  // A refusal from a plugin without a field: shown on the name, cleared by any change
  const [pluginErrorOnName, setPluginErrorOnName] = useState<string | undefined>();
  const inputRef = useRef<HTMLInputElement>(null);
  const pluginFields = useStrapiApp('FolderFormDialog', (state) =>
    state.formFields.get('upload-folder')
  );
  const [createFolder, { isLoading: isCreating }] = useCreateFolderMutation();
  const [updateFolder, { isLoading: isUpdating }] = useUpdateFolderMutation();

  const isLoading = mode === 'rename' ? isUpdating : isCreating;

  useEffect(() => {
    if (open) {
      setName(initialName);
      setFieldError(undefined);
      setPluginValues(undefined);
      setPluginErrors(undefined);
      setPluginErrorOnName(undefined);
    }
  }, [open, initialName]);

  // Focus the name input when the dialog opens. This runs from Radix's
  // open auto-focus rather than an effect or `autoFocus`: the dialog portal
  // mounts its content a render after `open` flips, so an effect here still
  // sees an empty ref, and `autoFocus` would make Radix skip this hook.
  const handleOpenAutoFocus = (event: Event) => {
    const input = inputRef.current;

    if (!input) {
      return;
    }

    event.preventDefault();
    input.focus();

    // Renaming starts from the current name, so select it: typing replaces
    // the whole thing, as in Finder / VS Code / GitHub.
    if (mode === 'rename') {
      input.select();
    }
  };

  const handlePluginChange = useCallback((pluginId: string, value: unknown) => {
    setPluginValues((current) => ({ ...current, [pluginId]: value }));
    setPluginErrors((current) => (current ? { ...current, [pluginId]: undefined } : current));
    setPluginErrorOnName(undefined);
  }, []);

  const plugins = pluginValues ? { plugins: pluginValues } : {};

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const trimmedName = name.trim();

    if (!trimmedName) {
      setFieldError(
        formatMessage({
          id: getTranslationKey('folder.create.form.error.name-required'),
          defaultMessage: 'Name is required',
        })
      );
      return;
    }

    try {
      if (props.mode === 'rename') {
        await updateFolder({
          id: props.folderId,
          name: trimmedName,
          parent: parentFolderId,
          ...plugins,
        }).unwrap();
        // Matches the legacy folder-edit payload. This dialog only renames
        // (parent is fixed), so the location never changes here.
        trackUsage('didEditMediaLibraryElements', {
          location: MEDIA_LIBRARY_LOCATION,
          type: 'folder',
          changeLocation: false,
        });
      } else {
        await createFolder({ name: trimmedName, parent: parentFolderId, ...plugins }).unwrap();
        trackUsage('didAddMediaLibraryFolders', { location: MEDIA_LIBRARY_LOCATION });
      }

      toggleNotification({
        type: 'success',
        message:
          mode === 'rename'
            ? formatMessage({
                id: getTranslationKey('folder.rename.success'),
                defaultMessage: 'Folder has been renamed',
              })
            : formatMessage({
                id: getTranslationKey('folder.create.success'),
                defaultMessage: 'Folder has been created',
              }),
      });

      onClose();
    } catch (err) {
      const apiError = err as ApiError;
      const errorsOfPlugins = getPluginErrors(apiError);
      // A plugin can refuse a save without a field in the dialog: its message then shows on the name
      const allShown =
        errorsOfPlugins !== undefined &&
        Object.keys(errorsOfPlugins).every((pluginId) =>
          pluginFields.some((field) => field.pluginId === pluginId)
        );

      if (errorsOfPlugins && allShown) {
        setPluginErrors(errorsOfPlugins);
      } else if (errorsOfPlugins && apiError?.message) {
        setPluginErrorOnName(apiError.message);
      } else if (apiError?.message) {
        setFieldError(apiError.message);
      } else {
        toggleNotification({
          type: 'danger',
          message:
            mode === 'rename'
              ? formatMessage({
                  id: getTranslationKey('folder.rename.form.error.unknown'),
                  defaultMessage: 'An error occurred while renaming the folder',
                })
              : formatMessage({
                  id: getTranslationKey('folder.create.form.error.unknown'),
                  defaultMessage: 'An error occurred while creating the folder',
                }),
        });
      }
    }
  };

  return (
    <UnsavedChangesModal
      open={open}
      onOpenChange={onClose}
      hasUnsavedChanges={name !== initialName || pluginValues !== undefined}
    >
      <StyledModalContent onOpenAutoFocus={handleOpenAutoFocus}>
        <Modal.Header>
          <Modal.Title>
            {props.mode === 'rename'
              ? formatMessage({
                  id: getTranslationKey('folder.rename.title'),
                  defaultMessage: 'Rename folder',
                })
              : formatMessage(
                  {
                    id: getTranslationKey('folder.create.title-in'),
                    defaultMessage: 'New folder in {folderName}',
                  },
                  { folderName: props.parentFolderName }
                )}
          </Modal.Title>
        </Modal.Header>
        <form onSubmit={handleSubmit}>
          <Modal.Body>
            <Flex direction="column" alignItems="stretch" gap={4}>
              <Field.Root error={fieldError ?? pluginErrorOnName} name="name" required>
                <Field.Label>
                  {formatMessage({
                    id: getTranslationKey('folder.form.name.label'),
                    defaultMessage: 'Folder name',
                  })}
                </Field.Label>
                <TextInput
                  ref={inputRef}
                  value={name}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                    setName(e.target.value);
                    setFieldError(undefined);
                    setPluginErrorOnName(undefined);
                  }}
                />
                <Field.Error />
              </Field.Root>
              <PluginFormFields
                form="upload-folder"
                values={pluginValues}
                errors={pluginErrors}
                onChange={handlePluginChange}
                disabled={isLoading}
                entityId={props.mode === 'rename' ? props.folderId : undefined}
                parentFolderId={parentFolderId}
              />
            </Flex>
          </Modal.Body>
          <Modal.Footer>
            <Flex gap={2} justifyContent="space-between" width="100%">
              <Modal.Close>
                <Button variant="tertiary" type="button">
                  {formatMessage({ id: 'app.components.Button.cancel', defaultMessage: 'Cancel' })}
                </Button>
              </Modal.Close>
              <Button
                type="submit"
                loading={isLoading}
                disabled={
                  mode === 'rename' &&
                  name.trim() === initialName.trim() &&
                  pluginValues === undefined
                }
              >
                {mode === 'rename'
                  ? formatMessage({
                      id: getTranslationKey('folder.rename.submit'),
                      defaultMessage: 'Save',
                    })
                  : formatMessage({
                      id: getTranslationKey('folder.create.submit'),
                      defaultMessage: 'Create folder',
                    })}
              </Button>
            </Flex>
          </Modal.Footer>
        </form>
      </StyledModalContent>
    </UnsavedChangesModal>
  );
};
