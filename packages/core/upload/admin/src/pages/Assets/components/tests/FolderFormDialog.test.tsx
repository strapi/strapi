import * as React from 'react';

import { render, screen, fireEvent, waitFor } from '@tests/utils';

import { FolderFormDialog } from '../FolderFormDialog';

import type {
  unstable_FormFieldsArgs as FormFieldsArgs,
  unstable_FormFieldsProps as FormFieldsProps,
} from '@strapi/admin/strapi-admin';

const mockToggleNotification = jest.fn();
const mockUnwrap = jest.fn();
const mockCreateFolder = jest.fn().mockReturnValue({ unwrap: mockUnwrap });
const mockUpdateUnwrap = jest.fn();
const mockUpdateFolder = jest.fn().mockReturnValue({ unwrap: mockUpdateUnwrap });
const mockTrackUsage = jest.fn();
let mockIsCreating = false;

jest.mock('../../../../services/folders', () => ({
  useCreateFolderMutation: () => [mockCreateFolder, { isLoading: mockIsCreating }],
  useUpdateFolderMutation: () => [mockUpdateFolder, { isLoading: false }],
}));

jest.mock('@strapi/admin/strapi-admin', () => ({
  ...jest.requireActual('@strapi/admin/strapi-admin'),
  useNotification: () => ({ toggleNotification: mockToggleNotification }),
}));

jest.mock('../../../../hooks/useTracking', () => ({
  ...jest.requireActual('../../../../hooks/useTracking'),
  useTracking: () => ({ trackUsage: mockTrackUsage }),
}));

const createProps = {
  open: true,
  mode: 'create',
  parentFolderName: 'Home',
  parentFolderId: null,
  onClose: jest.fn(),
} satisfies React.ComponentProps<typeof FolderFormDialog>;

const renameProps = {
  open: true,
  mode: 'rename',
  folderId: 5,
  initialName: 'Photos',
  parentFolderId: 7,
  onClose: jest.fn(),
} satisfies React.ComponentProps<typeof FolderFormDialog>;

describe('FolderFormDialog', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsCreating = false;
    mockUnwrap.mockResolvedValue({});
    mockUpdateUnwrap.mockResolvedValue({});
  });

  describe('create mode', () => {
    it('renders modal with title "New folder in Home" and a "Folder name" input', () => {
      render(<FolderFormDialog {...createProps} />);

      expect(screen.getByText('New folder in Home')).toBeInTheDocument();
      expect(screen.getByRole('textbox')).toBeInTheDocument();
      // Field label
      expect(screen.getByText('Folder name')).toBeInTheDocument();
    });

    it('Cancel button calls onClose', () => {
      const onClose = jest.fn();
      render(<FolderFormDialog {...createProps} onClose={onClose} />);

      fireEvent.click(screen.getByRole('button', { name: /cancel/i }));

      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('shows inline "Name is required" error and does not call API when submitting with empty name', async () => {
      render(<FolderFormDialog {...createProps} />);

      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));

      await waitFor(() => {
        expect(screen.getByText('Name is required')).toBeInTheDocument();
      });
      expect(mockCreateFolder).not.toHaveBeenCalled();
    });

    it('shows inline error and does not call API when submitting with whitespace-only name', async () => {
      render(<FolderFormDialog {...createProps} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: '   ' } });
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));

      await waitFor(() => {
        expect(screen.getByText('Name is required')).toBeInTheDocument();
      });
      expect(mockCreateFolder).not.toHaveBeenCalled();
    });

    it('calls createFolder with trimmed name and null parent when parentFolderId is null', async () => {
      render(<FolderFormDialog {...createProps} parentFolderId={null} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My Folder' } });
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));

      await waitFor(() => {
        expect(mockCreateFolder).toHaveBeenCalledWith({ name: 'My Folder', parent: null });
      });
    });

    it('calls createFolder with the current parentFolderId as parent', async () => {
      render(<FolderFormDialog {...createProps} parentFolderId={5} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Sub Folder' } });
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));

      await waitFor(() => {
        expect(mockCreateFolder).toHaveBeenCalledWith({ name: 'Sub Folder', parent: 5 });
      });
    });

    it('on success: calls toggleNotification with type "success" and calls onClose', async () => {
      const onClose = jest.fn();
      render(<FolderFormDialog {...createProps} onClose={onClose} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'New Folder' } });
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));

      await waitFor(() => {
        expect(mockToggleNotification).toHaveBeenCalledWith({
          type: 'success',
          message: 'Folder has been created',
        });
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('shows inline API validation error (e.g. duplicate name) below the input', async () => {
      mockUnwrap.mockRejectedValue({ message: 'A folder with that name already exists' });
      render(<FolderFormDialog {...createProps} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Existing Folder' } });
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));

      await waitFor(() => {
        expect(screen.getByText('A folder with that name already exists')).toBeInTheDocument();
      });
      expect(mockToggleNotification).not.toHaveBeenCalled();
    });

    it('calls toggleNotification with type "danger" on unknown API error', async () => {
      mockUnwrap.mockRejectedValue({});
      render(<FolderFormDialog {...createProps} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Some Folder' } });
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));

      await waitFor(() => {
        expect(mockToggleNotification).toHaveBeenCalledWith({
          type: 'danger',
          message: 'An error occurred while creating the folder',
        });
      });
    });

    it('renders the parentFolderName in the dialog title', () => {
      render(<FolderFormDialog {...createProps} parentFolderName="Documents" />);

      expect(screen.getByText('New folder in Documents')).toBeInTheDocument();
    });

    it('does not render when open is false', () => {
      render(<FolderFormDialog {...createProps} open={false} />);

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('clears name and error when reopened', async () => {
      const { rerender } = render(<FolderFormDialog {...createProps} open={true} />);

      // Type a name and trigger an error
      fireEvent.change(screen.getByRole('textbox'), { target: { value: '  ' } });
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));
      expect(await screen.findByText('Name is required')).toBeInTheDocument();

      // Close and reopen
      rerender(<FolderFormDialog {...createProps} open={false} />);
      rerender(<FolderFormDialog {...createProps} open={true} />);

      expect(screen.getByRole('textbox')).toHaveValue('');
      expect(screen.queryByText('Name is required')).not.toBeInTheDocument();
    });
  });

  describe('rename mode', () => {
    it('renders the "Rename folder" title and a "Save" submit button', () => {
      render(<FolderFormDialog {...renameProps} />);

      expect(screen.getByText('Rename folder')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    });

    it('prefills the input with the current folder name', () => {
      render(<FolderFormDialog {...renameProps} />);

      expect(screen.getByRole('textbox')).toHaveValue('Photos');
    });

    it('selects the whole name on open, so typing replaces it', () => {
      render(<FolderFormDialog {...renameProps} />);

      const input = screen.getByRole('textbox') as HTMLInputElement;
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe('Photos'.length);
    });

    it('disables Save while the name is unchanged and enables it once it differs', () => {
      render(<FolderFormDialog {...renameProps} />);

      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Pictures' } });

      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });

    it('keeps Save disabled when only surrounding whitespace changed', () => {
      render(<FolderFormDialog {...renameProps} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: '  Photos  ' } });

      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('calls updateFolder with the id, the trimmed name and the existing parent', async () => {
      render(<FolderFormDialog {...renameProps} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: '  Pictures  ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(mockUpdateFolder).toHaveBeenCalledWith({
          id: 5,
          name: 'Pictures',
          parent: 7,
        });
      });
      expect(mockCreateFolder).not.toHaveBeenCalled();
    });

    it('sends parent null for a folder that already sits at the root', async () => {
      render(<FolderFormDialog {...renameProps} parentFolderId={null} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Pictures' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(mockUpdateFolder).toHaveBeenCalledWith({
          id: 5,
          name: 'Pictures',
          parent: null,
        });
      });
    });

    it('on success: toasts and closes', async () => {
      const onClose = jest.fn();
      render(<FolderFormDialog {...renameProps} onClose={onClose} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Pictures' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(mockToggleNotification).toHaveBeenCalledWith({
          type: 'success',
          message: 'Folder has been renamed',
        });
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('shows an API validation error inline without toasting', async () => {
      mockUpdateUnwrap.mockRejectedValue({ message: 'A folder with this name already exists' });
      render(<FolderFormDialog {...renameProps} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Drafts' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(screen.getByText('A folder with this name already exists')).toBeInTheDocument();
      });
      expect(mockToggleNotification).not.toHaveBeenCalled();
    });

    it('toasts a danger message when the failure carries no message', async () => {
      mockUpdateUnwrap.mockRejectedValue({});
      render(<FolderFormDialog {...renameProps} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Drafts' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(mockToggleNotification).toHaveBeenCalledWith({
          type: 'danger',
          message: 'An error occurred while renaming the folder',
        });
      });
    });

    it('shows "Name is required" and calls nothing when the name is cleared', async () => {
      render(<FolderFormDialog {...renameProps} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(screen.getByText('Name is required')).toBeInTheDocument();
      });
      expect(mockUpdateFolder).not.toHaveBeenCalled();
    });
  });

  describe('unsaved changes', () => {
    const UNSAVED_MESSAGE =
      'You have unsaved changes. Are you sure you want to close? All your modifications will be lost.';

    it('closes without asking while the name is unchanged', async () => {
      const onClose = jest.fn();
      const { user } = render(<FolderFormDialog {...renameProps} onClose={onClose} />);

      await user.click(screen.getByRole('button', { name: 'Close modal' }));

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });

    it('asks for confirmation from the close button once the name is changed', async () => {
      const onClose = jest.fn();
      const { user } = render(<FolderFormDialog {...renameProps} onClose={onClose} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Holidays' } });
      await user.click(screen.getByRole('button', { name: 'Close modal' }));

      expect(await screen.findByRole('alertdialog')).toHaveTextContent(UNSAVED_MESSAGE);
      expect(onClose).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Confirm' }));

      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('asks for confirmation from Cancel once a name is typed', async () => {
      const onClose = jest.fn();
      const { user } = render(<FolderFormDialog {...createProps} onClose={onClose} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Holidays' } });
      await user.click(screen.getByRole('button', { name: /cancel/i }));

      expect(await screen.findByRole('alertdialog')).toHaveTextContent(UNSAVED_MESSAGE);
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  describe('tracking', () => {
    it('fires didAddMediaLibraryFolders with the upload location after a successful create', async () => {
      render(<FolderFormDialog {...createProps} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'New Folder' } });
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));

      await waitFor(() => {
        expect(mockTrackUsage).toHaveBeenCalledWith('didAddMediaLibraryFolders', {
          location: 'upload',
        });
      });
    });

    it('fires didEditMediaLibraryElements with the upload location after a successful rename', async () => {
      render(<FolderFormDialog {...renameProps} />);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Pictures' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(mockTrackUsage).toHaveBeenCalledWith('didEditMediaLibraryElements', {
          location: 'upload',
          type: 'folder',
          changeLocation: false,
        });
      });
    });
  });

  describe('plugin fields', () => {
    const SpaceField = ({
      value,
      error,
      onChange,
      disabled,
      entityId,
      parentFolderId,
    }: FormFieldsProps) => (
      <>
        <button type="button" disabled={disabled} onClick={() => onChange({ space: 'france' })}>
          {`Space of ${entityId ?? 'new'} in ${parentFolderId ?? 'home'}: ${JSON.stringify(value ?? null)}`}
        </button>
        {error ? <p>{`Space error: ${JSON.stringify(error)}`}</p> : null}
      </>
    );

    /** Sets its value as soon as it mounts, like a field with a default */
    const TagField = ({ onChange }: FormFieldsProps) => {
      React.useEffect(() => {
        onChange('blue');
      }, [onChange]);

      return <p>Tag field</p>;
    };

    const renderWithFields = (ui: React.ReactElement, fields: FormFieldsArgs[]) =>
      render(ui, {
        providerOptions: {
          formFields: {
            get: (form: string) => (form === 'upload-folder' ? fields : []),
            replaces: () => false,
          } as never,
        },
      });

    const spaces = [{ pluginId: 'spaces', Component: SpaceField }];

    it('widens the dialog when a plugin adds fields, and keeps a name-only dialog narrow', () => {
      const { unmount } = renderWithFields(<FolderFormDialog {...createProps} />, []);
      expect(getComputedStyle(screen.getByRole('dialog')).maxWidth).toBe('51.6rem');
      unmount();

      renderWithFields(<FolderFormDialog {...createProps} />, spaces);
      expect(getComputedStyle(screen.getByRole('dialog')).maxWidth).toBe('64rem');
    });

    it('shows the field below the name, with the parent folder and no folder on create', () => {
      renderWithFields(<FolderFormDialog {...createProps} parentFolderId={4} />, spaces);

      const field = screen.getByRole('button', { name: 'Space of new in 4: null' });
      expect(screen.getByRole('textbox').compareDocumentPosition(field)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING
      );
    });

    it('creates the folder with the plugin value under plugins', async () => {
      renderWithFields(<FolderFormDialog {...createProps} />, spaces);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Campaigns' } });
      fireEvent.click(screen.getByRole('button', { name: 'Space of new in home: null' }));
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));

      await waitFor(() => {
        expect(mockCreateFolder).toHaveBeenCalledWith({
          name: 'Campaigns',
          parent: null,
          plugins: { spaces: { space: 'france' } },
        });
      });
    });

    it('sends no plugins while no plugin set a value', async () => {
      renderWithFields(<FolderFormDialog {...createProps} />, spaces);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Campaigns' } });
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));

      await waitFor(() => {
        expect(mockCreateFolder).toHaveBeenCalledWith({ name: 'Campaigns', parent: null });
      });
    });

    it('gives the folder and its parent on rename, and saves a change of the plugin value only', async () => {
      renderWithFields(<FolderFormDialog {...renameProps} />, spaces);

      expect(screen.getByRole('button', { name: /save/i })).toBeDisabled();

      fireEvent.click(screen.getByRole('button', { name: 'Space of 5 in 7: null' }));
      fireEvent.click(screen.getByRole('button', { name: /save/i }));

      await waitFor(() => {
        expect(mockUpdateFolder).toHaveBeenCalledWith({
          id: 5,
          name: 'Photos',
          parent: 7,
          plugins: { spaces: { space: 'france' } },
        });
      });
    });

    it('keeps the values of two plugins that change them in the same render', async () => {
      renderWithFields(<FolderFormDialog {...createProps} />, [
        { pluginId: 'tags', Component: TagField },
        { pluginId: 'labels', Component: TagField },
      ]);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Campaigns' } });
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));

      await waitFor(() => {
        expect(mockCreateFolder).toHaveBeenCalledWith({
          name: 'Campaigns',
          parent: null,
          plugins: { tags: 'blue', labels: 'blue' },
        });
      });
    });

    it.each([
      ['at the plugin', ['plugins', 'spaces'], '"This space is not allowed"'],
      [
        'at a field of the plugin',
        ['plugins', 'spaces', 'space'],
        '{"space":"This space is not allowed"}',
      ],
    ])(
      'shows a server error %s on the plugin field, not on the name',
      async (_case, path, shown) => {
        mockUnwrap.mockRejectedValue({
          name: 'ValidationError',
          message: 'This space is not allowed',
          details: { errors: [{ path, message: 'This space is not allowed' }] },
        });
        renderWithFields(<FolderFormDialog {...createProps} />, spaces);

        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Campaigns' } });
        fireEvent.click(screen.getByRole('button', { name: 'Space of new in home: null' }));
        fireEvent.click(screen.getByRole('button', { name: /create folder/i }));

        expect(await screen.findByText(`Space error: ${shown}`)).toBeInTheDocument();
        expect(screen.queryByText('This space is not allowed')).not.toBeInTheDocument();
        expect(mockToggleNotification).not.toHaveBeenCalled();
      }
    );

    it('shows the error of a plugin without a field in the dialog on the name', async () => {
      mockUnwrap.mockRejectedValue({
        name: 'ValidationError',
        message: 'A space is required',
        details: { errors: [{ path: ['plugins', 'other'], message: 'A space is required' }] },
      });
      renderWithFields(<FolderFormDialog {...createProps} />, spaces);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Campaigns' } });
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));

      expect(await screen.findByText('A space is required')).toBeInTheDocument();
    });

    it('shows each error where it belongs when a plugin with a field and one without both refuse', async () => {
      mockUnwrap.mockRejectedValue({
        name: 'ValidationError',
        message: 'This space is not allowed',
        details: {
          errors: [
            { path: ['plugins', 'spaces'], message: 'This space is not allowed' },
            { path: ['plugins', 'other'], message: 'A tag is required' },
          ],
        },
      });
      renderWithFields(<FolderFormDialog {...createProps} />, spaces);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Campaigns' } });
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));

      expect(
        await screen.findByText('Space error: "This space is not allowed"')
      ).toBeInTheDocument();
      expect(screen.getByText('A tag is required')).toBeInTheDocument();
      expect(screen.queryByText('This space is not allowed')).not.toBeInTheDocument();
    });

    it.each([
      ['clears the error of a plugin without a field', ['plugins', 'other'], false],
      ['keeps an error of core', undefined, true],
    ])('on a plugin change, %s on the name', async (_case, path, kept) => {
      mockUnwrap.mockRejectedValue({
        name: 'ValidationError',
        message: 'Refused',
        details: path ? { errors: [{ path, message: 'Refused' }] } : {},
      });
      renderWithFields(<FolderFormDialog {...createProps} />, spaces);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Campaigns' } });
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));
      expect(await screen.findByText('Refused')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Space of new in home: null' }));

      expect(screen.queryByText('Refused') !== null).toBe(kept);
    });

    it('clears the error of a field when its plugin changes its value', async () => {
      mockUnwrap.mockRejectedValue({
        name: 'ValidationError',
        message: 'This space is not allowed',
        details: {
          errors: [{ path: ['plugins', 'spaces'], message: 'This space is not allowed' }],
        },
      });
      renderWithFields(<FolderFormDialog {...createProps} />, spaces);

      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Campaigns' } });
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));
      expect(await screen.findByText(/Space error/)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /^Space of/ }));

      expect(screen.queryByText(/Space error/)).not.toBeInTheDocument();
    });

    it('disables the fields while the folder is saved', () => {
      mockIsCreating = true;
      renderWithFields(<FolderFormDialog {...createProps} />, spaces);

      expect(screen.getByRole('button', { name: 'Space of new in home: null' })).toBeDisabled();
    });

    it('mounts the fields once with no value when the dialog opens again', async () => {
      const mountedWith = jest.fn();
      const SpaceOnMount = (props: FormFieldsProps) => {
        React.useEffect(() => {
          mountedWith(props.value);
          // eslint-disable-next-line react-hooks/exhaustive-deps
        }, []);

        return <SpaceField {...props} />;
      };
      const { rerender } = renderWithFields(<FolderFormDialog {...createProps} />, [
        { pluginId: 'spaces', Component: SpaceOnMount },
      ]);

      fireEvent.click(screen.getByRole('button', { name: 'Space of new in home: null' }));
      rerender(<FolderFormDialog {...createProps} open={false} />);
      rerender(<FolderFormDialog {...createProps} open={true} />);

      expect(mountedWith.mock.calls).toEqual([[undefined], [undefined]]);

      // The value of the cancelled dialog is not sent with the next create
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Campaigns' } });
      fireEvent.click(screen.getByRole('button', { name: /create folder/i }));

      await waitFor(() => {
        expect(mockCreateFolder).toHaveBeenCalledWith({ name: 'Campaigns', parent: null });
      });
    });

    it('asks for confirmation on close once a plugin value is set', async () => {
      const onClose = jest.fn();
      const { user } = renderWithFields(
        <FolderFormDialog {...renameProps} onClose={onClose} />,
        spaces
      );

      fireEvent.click(screen.getByRole('button', { name: 'Space of 5 in 7: null' }));
      await user.click(screen.getByRole('button', { name: 'Close modal' }));

      expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });
  });
});
