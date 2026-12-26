import * as React from 'react';

import { act, fireEvent, render, screen, server, waitFor } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import { ASSET_DETAILS_TRIGGER_PROPS, ASSET_ITEM_CONTROL_PROPS } from '../../../constants';
import {
  AssetDetails,
  AssetDetailsDrawer,
  AssetDetailsDrawerFromUrl,
  getBusyMessage,
} from '../AssetDetailsDrawer';

import type { AssetWithPopulatedCreatedBy } from '../../../../../../../shared/contracts/files';
import type {
  unstable_FormFieldsArgs as FormFieldsArgs,
  unstable_FormFieldsProps as FormFieldsProps,
} from '@strapi/admin/strapi-admin';

const baseAsset = {
  id: 1,
  name: 'photo.png',
  alternativeText: 'A photo',
  caption: 'A caption',
  ext: '.png',
  mime: 'image/png',
  size: 1024,
  width: 800,
  height: 600,
  hash: 'photo',
  url: '/uploads/photo.png',
  folder: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  formats: {},
  createdBy: null,
} as unknown as AssetWithPopulatedCreatedBy;

const buildFoldersHandler = () =>
  http.get('/upload/folders', () =>
    HttpResponse.json({
      data: [
        { id: 1, name: 'Test', pathId: 1, path: '/1' },
        { id: 2, name: 'Second', pathId: 2, path: '/1/2' },
      ],
    })
  );

const captureUpdateRequest = (responseAsset: AssetWithPopulatedCreatedBy = baseAsset) => {
  let resolveRequest: (request: { id: string | null; body: FormData }) => void;
  let rejectRequest: (error: unknown) => void;

  const requestPromise = new Promise<{ id: string | null; body: FormData }>((resolve, reject) => {
    resolveRequest = resolve;
    rejectRequest = reject;
  });

  server.use(
    http.put('/upload/files/:id', async ({ request, params }) => {
      try {
        resolveRequest({
          id: String(params.id),
          body: await request.formData(),
        });
      } catch (error) {
        rejectRequest(error);
      }

      return HttpResponse.json(responseAsset);
    })
  );

  return requestPromise;
};

const buildSettingsHandler = (aiMetadata = false, aiMetadataAvailable = true) =>
  http.get('/upload/settings', () =>
    HttpResponse.json({
      data: {
        sizeOptimization: true,
        responsiveDimensions: true,
        autoOrientation: true,
        aiMetadata,
        aiMetadataAvailable,
      },
    })
  );

describe('AssetDetails (asset details drawer body)', () => {
  beforeEach(() => {
    server.use(buildFoldersHandler(), buildSettingsHandler());
  });

  it('seeds the form from the asset and keeps the save button disabled until a field changes', async () => {
    render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);

    const saveButton = await screen.findByRole('button', { name: 'Save changes' });
    expect(saveButton).toBeDisabled();
    expect(screen.getByDisplayValue('photo.png')).toBeInTheDocument();
    expect(screen.getByDisplayValue('A caption')).toBeInTheDocument();
    expect(screen.getByDisplayValue('A photo')).toBeInTheDocument();
  });

  it('opens the fullscreen crop editor from the preview and closes on cancel', async () => {
    const { user } = render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);
    await screen.findByRole('combobox');

    expect(screen.queryByRole('button', { name: 'Apply' })).not.toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: 'Crop' }));

    expect(await screen.findByRole('button', { name: 'Apply' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save as copy' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Apply' })).not.toBeInTheDocument()
    );
  });

  it('enables save when a field is edited and submits the new fileInfo to the update endpoint', async () => {
    const updateRequest = captureUpdateRequest({ ...baseAsset, name: 'updated.png' });

    const { user } = render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);

    const nameInput = await screen.findByDisplayValue('photo.png');
    // The field starts disabled until the RBAC check resolves.
    await waitFor(() => expect(nameInput).toBeEnabled());
    await user.clear(nameInput);
    await user.type(nameInput, 'updated.png');

    const saveButton = screen.getByRole('button', { name: 'Save changes' });
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    const captured = await updateRequest;
    expect(captured.id).toBe('1');

    const rawFileInfo = captured.body.get('fileInfo');
    expect(typeof rawFileInfo).toBe('string');
    const fileInfo = JSON.parse(rawFileInfo as string);
    expect(fileInfo).toMatchObject({
      name: 'updated.png',
      caption: 'A caption',
      alternativeText: 'A photo',
      folder: null,
    });
  });

  it('surfaces the server error message when the metadata save fails', async () => {
    server.use(
      http.put('*/upload/files/:id', () =>
        HttpResponse.json({ error: { message: 'name must be unique' } }, { status: 400 })
      )
    );

    const { user } = render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);

    const nameInput = await screen.findByDisplayValue('photo.png');
    await waitFor(() => expect(nameInput).toBeEnabled());
    await user.clear(nameInput);
    await user.type(nameInput, 'taken.png');

    const saveButton = screen.getByRole('button', { name: 'Save changes' });
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    await screen.findByText('name must be unique');
  });

  it('renders the Media Library root option plus every folder returned by the API', async () => {
    const { user } = render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);

    const select = await screen.findByRole('combobox');
    await user.click(select);

    await screen.findByRole('option', { name: 'Home' });
    expect(screen.getByRole('option', { name: 'Test' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Second' })).toBeInTheDocument();
  });

  it('sends the selected folder id when the location changes to a non-root folder', async () => {
    const updateRequest = captureUpdateRequest({ ...baseAsset, folder: 2 });

    const { user } = render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);

    const select = await screen.findByRole('combobox');
    await user.click(select);
    await user.click(await screen.findByRole('option', { name: 'Second' }));

    const saveButton = screen.getByRole('button', { name: 'Save changes' });
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    const captured = await updateRequest;
    const fileInfo = JSON.parse(captured.body.get('fileInfo') as string);
    expect(fileInfo.folder).toBe(2);
  });

  it('keeps location selectable and dirty-tracks the move back to the Media Library root', async () => {
    const assetInFolder = { ...baseAsset, folder: 2 };
    const updateRequest = captureUpdateRequest({ ...assetInFolder, folder: null });

    const { user } = render(<AssetDetails asset={assetInFolder} closeDetails={jest.fn()} />);

    const select = await screen.findByRole('combobox');
    await user.click(select);
    await user.click(await screen.findByRole('option', { name: 'Home' }));

    const saveButton = screen.getByRole('button', { name: 'Save changes' });
    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    const captured = await updateRequest;
    const fileInfo = JSON.parse(captured.body.get('fileInfo') as string);
    expect(fileInfo.folder).toBeNull();
  });

  it('deletes the asset, reports it, closes the drawer, and toasts the parent folder name', async () => {
    const closeDetails = jest.fn();
    const onAssetDelete = jest.fn();
    const assetInFolder = { ...baseAsset, folder: 2 };
    let deleteId: string | null = null;
    server.use(
      http.delete('/upload/files/:id', ({ params }) => {
        deleteId = String(params.id);
        return HttpResponse.json({ id: Number(params.id) });
      })
    );

    const { user } = render(
      <AssetDetails
        asset={assetInFolder}
        closeDetails={closeDetails}
        onAssetDelete={onAssetDelete}
      />
    );

    // Wait for folders query so the toast can resolve the folder name.
    await screen.findByRole('combobox');

    const trashButton = await screen.findByRole('button', { name: 'Delete this file' });
    await user.click(trashButton);

    // Dialog opens via Radix AlertDialog — match by the body copy.
    await screen.findByText(/This file cannot be recovered/i);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(deleteId).toBe('1'));
    await waitFor(() => expect(closeDetails).toHaveBeenCalledTimes(1));
    expect(onAssetDelete).toHaveBeenCalledWith(1);
  });

  it('deletes the asset currently shown after the drawer switches assets', async () => {
    const firstAsset = { ...baseAsset, id: 1, name: 'first.png' };
    const secondAsset = { ...baseAsset, id: 2, name: 'second.png' };
    let deleteId: string | null = null;

    server.use(
      http.delete('/upload/files/:id', ({ params }) => {
        deleteId = String(params.id);
        return HttpResponse.json({ id: Number(params.id) });
      })
    );

    const closeDetails = jest.fn();
    const { user, rerender } = render(
      <AssetDetails asset={firstAsset} closeDetails={closeDetails} />
    );
    await screen.findByRole('combobox');

    rerender(<AssetDetails asset={secondAsset} closeDetails={closeDetails} />);
    expect(await screen.findByDisplayValue('second.png')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Delete this file' }));
    await screen.findByText(/This file cannot be recovered/i);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(deleteId).not.toBeNull());
    expect(deleteId).toBe('2');
  });

  it('keeps the drawer open and surfaces the error message when the delete request fails', async () => {
    const closeDetails = jest.fn();
    server.use(
      http.delete('*/upload/files/:id', () =>
        HttpResponse.json(
          { error: { message: 'This file is used by 3 entries.' } },
          { status: 400 }
        )
      )
    );

    const { user } = render(<AssetDetails asset={baseAsset} closeDetails={closeDetails} />);

    await screen.findByRole('combobox');
    await user.click(await screen.findByRole('button', { name: 'Delete this file' }));
    await screen.findByText(/This file cannot be recovered/i);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await screen.findByText('This file is used by 3 entries.');
    await waitFor(() => expect(closeDetails).not.toHaveBeenCalled());
  });

  it('surfaces the server error message when the replace request fails', async () => {
    server.use(
      http.post('*/upload/files/:id/replace', () =>
        HttpResponse.json(
          { error: { message: 'photo.png exceeds size limit of 100 KB.' } },
          { status: 413 }
        )
      )
    );

    const { user } = render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);
    await screen.findByRole('combobox');

    await user.click(await screen.findByRole('button', { name: 'Replace this file' }));
    await screen.findByText(/Replace this media file\?/i);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['hello'], 'photo.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await screen.findByText('photo.png exceeds size limit of 100 KB.');
  });

  describe('replace rejected as too large', () => {
    const replaceWith = async (response: () => Response) => {
      server.use(http.post('*/upload/files/:id/replace', response));

      const utils = render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);
      await screen.findByRole('combobox');

      await utils.user.click(await screen.findByRole('button', { name: 'Replace this file' }));
      await screen.findByText(/Replace this media file\?/i);
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
      const file = new File(['hello'], 'photo.png', { type: 'image/png' });
      fireEvent.change(fileInput, { target: { files: [file] } });

      return utils;
    };

    const bodyParserRejection = () =>
      HttpResponse.json(
        {
          data: null,
          error: {
            status: 413,
            name: 'PayloadTooLargeError',
            message: 'FileTooBig',
            details: { code: 'FileTooBig', limit: 200 * 1024 * 1024 },
          },
        },
        { status: 413 }
      );

    it('names the body parser limit and keeps the toast until dismissed', async () => {
      jest.useFakeTimers({ advanceTimers: true });

      try {
        await replaceWith(bodyParserRejection);

        const cause = await screen.findByText(/Exceeds the server request limit of 210 MB\./);
        expect(cause).toHaveTextContent(
          'Exceeds the server request limit of 210 MB. To raise it, a developer can increase formidable.maxFileSize on the strapi::body middleware, together with upload.config.sizeLimit.'
        );

        act(() => {
          jest.advanceTimersByTime(60_000);
        });

        expect(
          screen.getByText(/Exceeds the server request limit of 210 MB\./)
        ).toBeInTheDocument();
      } finally {
        jest.useRealTimers();
      }
    });

    it('clears the toast when the drawer switches to another asset', async () => {
      const { rerender } = await replaceWith(bodyParserRejection);

      await screen.findByText(/Exceeds the server request limit of 210 MB\./);

      rerender(
        <AssetDetails asset={{ ...baseAsset, id: 2, name: 'other.png' }} closeDetails={jest.fn()} />
      );

      await waitFor(() =>
        expect(
          screen.queryByText(/Exceeds the server request limit of 210 MB\./)
        ).not.toBeInTheDocument()
      );
    });

    it('names upload.config.sizeLimit when the upload plugin rejected the file', async () => {
      await replaceWith(() =>
        HttpResponse.json(
          {
            data: null,
            error: {
              status: 413,
              name: 'PayloadTooLargeError',
              message: 'photo.png exceeds size limit of 100 KB.',
              details: { code: 'SizeLimitExceeded', limit: 100000 },
            },
          },
          { status: 413 }
        )
      );

      const cause = await screen.findByText(/Exceeds the Media Library upload limit of 100 KB\./);
      expect(cause).toHaveTextContent(
        'Exceeds the Media Library upload limit of 100 KB. To raise it, a developer can increase upload.config.sizeLimit.'
      );
    });

    it('points outside Strapi when a proxy answered 413', async () => {
      await replaceWith(
        () =>
          new HttpResponse('<html><body>413 Request Entity Too Large</body></html>', {
            status: 413,
            headers: { 'Content-Type': 'text/html' },
          })
      );

      await screen.findByText(
        'Rejected as too large before reaching Strapi. A limit outside Strapi, such as a reverse proxy, is the likely cause.'
      );
    });
  });

  it('opens the confirm dialog when the trigger is clicked and uploads the file picked after Continue', async () => {
    // The admin test environment stashes the jsdom `FormData` body on the
    // Request (see admin-test-utils request-body-stash), so `request.formData()`
    // reliably returns the picked file here instead of relying on undici's
    // cross-realm multipart serialization (which yields a `text/plain` body).
    let captured: {
      id: string | null;
      file: FormDataEntryValue | null;
      fileInfo: FormDataEntryValue | null;
    } = {
      id: null,
      file: null,
      fileInfo: null,
    };
    server.use(
      http.post('/upload/files/:id/replace', async ({ request, params }) => {
        const body = await request.formData();
        captured = {
          id: String(params.id),
          file: body.get('files'),
          fileInfo: body.get('fileInfo'),
        };
        return HttpResponse.json({ ...baseAsset, name: 'replacement.png' });
      })
    );

    const { user } = render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);
    await screen.findByRole('combobox');

    // Confirm dialog must NOT be visible before the trigger is clicked.
    expect(screen.queryByText(/Replace this media file\?/i)).not.toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: 'Replace this file' }));

    await screen.findByText(/Replace this media file\?/i);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    // After Continue, the dialog closes and the picker fires. The picker is an
    // OS-level dialog we cannot drive from jsdom, so simulate the file pick by
    // dispatching a change event on the hidden native input.
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();
    expect(fileInput).not.toHaveAttribute('multiple');

    const file = new File(['hello'], 'replacement.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => expect(captured.id).toBe('1'));
    expect(captured.file).toBeInstanceOf(File);
    expect((captured.file as File).name).toBe('replacement.png');
    expect(JSON.parse(String(captured.fileInfo))).toMatchObject({ name: 'photo.png' });
    // Success toast renders inside the drawer, above the preview, not in the
    // global notifications region.
    await screen.findByText(/File replaced\./i);
  });

  it('replaces the asset currently shown after the drawer switches assets', async () => {
    const firstAsset = { ...baseAsset, id: 1, name: 'first.png' };
    const secondAsset = { ...baseAsset, id: 2, name: 'second.png' };
    let replaceId: string | null = null;

    server.use(
      http.post('/upload/files/:id/replace', async ({ params }) => {
        replaceId = params.id as string;
        return HttpResponse.json({ ...secondAsset, name: 'replacement.png' });
      })
    );

    const closeDetails = jest.fn();
    const { user, rerender } = render(
      <AssetDetails asset={firstAsset} closeDetails={closeDetails} />
    );
    await screen.findByRole('combobox');

    rerender(<AssetDetails asset={secondAsset} closeDetails={closeDetails} />);
    expect(await screen.findByDisplayValue('second.png')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Replace this file' }));
    await screen.findByText(/Replace this media file\?/i);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['hello'], 'replacement.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => expect(replaceId).not.toBeNull());
    expect(replaceId).toBe('2');
  });

  // The overlay covers the form while a mutation is in flight. It had no
  // coverage at all, which meant the `z-index` it needs to clear the in-drawer
  // toast slot, and the priority order of the messages, were both free to
  // regress silently — including through the extraction of `BusyOverlay`, which
  // this drawer now shares with the list's rows and cards.
  describe('busy overlay', () => {
    /**
     * Holds a request open so the in-flight state can be asserted, and hands
     * back the release. Without this the mutation settles inside the same
     * `act()` and the overlay never appears in a queryable state.
     */
    const gateRequest = (method: 'post' | 'delete', path: string) => {
      let release: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });

      server.use(
        http[method](path, async () => {
          await gate;
          return HttpResponse.json(baseAsset);
        })
      );

      return () => release();
    };

    it('covers the form while a replace is in flight and clears it once settled', async () => {
      const release = gateRequest('post', '/upload/files/:id/replace');

      const { user } = render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);
      await screen.findByRole('combobox');

      await user.click(await screen.findByRole('button', { name: 'Replace this file' }));
      await screen.findByText(/Replace this media file\?/i);
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
      fireEvent.change(fileInput, {
        target: { files: [new File(['hello'], 'replacement.png', { type: 'image/png' })] },
      });

      const overlayLabel = await screen.findByText('Replacing the file…');
      expect(overlayLabel).toBeInTheDocument();

      // The overlay has to clear the in-drawer toast slot (z-index 10) or the
      // "File replaced." alert renders on top of it. Since `BusyOverlay` became
      // shared, that value is a defaulted prop rather than a literal in this
      // file, so it needs pinning here.
      const overlay = overlayLabel.parentElement?.parentElement;
      expect(overlay).toHaveStyle({ zIndex: '20', position: 'absolute' });

      release();

      await waitFor(() =>
        expect(screen.queryByText('Replacing the file…')).not.toBeInTheDocument()
      );
    });

    it('names the delete while a delete is in flight', async () => {
      const release = gateRequest('delete', '/upload/files/:id');

      const { user } = render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);
      await screen.findByRole('combobox');

      await user.click(await screen.findByRole('button', { name: 'Delete this file' }));
      await screen.findByText(/This file cannot be recovered/i);
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

      expect(await screen.findByText('Deleting the file…')).toBeInTheDocument();

      release();
    });

    it('renders no overlay while the drawer is idle', async () => {
      render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);
      await screen.findByRole('combobox');

      expect(screen.queryByText('Replacing the file…')).not.toBeInTheDocument();
      expect(screen.queryByText('Deleting the file…')).not.toBeInTheDocument();
      expect(screen.queryByText('Saving the copy…')).not.toBeInTheDocument();
    });

    // Driven directly rather than through the drawer: the branch order only
    // has an effect when two flags are true at once, and each trigger disables
    // itself while its own mutation runs, so the rendered UI can't stage the
    // overlap. Going through the component would pass whatever the order was.
    describe('getBusyMessage priority', () => {
      const idle = { isDeleting: false, isReplacing: false, isCropCopying: false };

      it('returns null when nothing is in flight', () => {
        expect(getBusyMessage(idle)).toBeNull();
      });

      it.each([
        ['delete', { ...idle, isDeleting: true }, 'Deleting the file…'],
        ['crop copy', { ...idle, isCropCopying: true }, 'Saving the copy…'],
        ['replace', { ...idle, isReplacing: true }, 'Replacing the file…'],
      ])('names the %s when it is the only one running', (_label, state, expected) => {
        expect(getBusyMessage(state)?.defaultMessage).toBe(expected);
      });

      it.each([
        ['delete over crop copy', { ...idle, isDeleting: true, isCropCopying: true }],
        ['delete over replace', { ...idle, isDeleting: true, isReplacing: true }],
      ])('prefers %s', (_label, state) => {
        expect(getBusyMessage(state)?.defaultMessage).toBe('Deleting the file…');
      });

      it('prefers crop copy over replace', () => {
        expect(
          getBusyMessage({ ...idle, isCropCopying: true, isReplacing: true })?.defaultMessage
        ).toBe('Saving the copy…');
      });
    });
  });

  it('shows the AI variant of the replace description when AI metadata is enabled in settings', async () => {
    server.use(buildSettingsHandler(true));

    const { user } = render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);
    await screen.findByRole('combobox');

    await user.click(await screen.findByRole('button', { name: 'Replace this file' }));

    await screen.findByText(/AI will generate new metadata after upload/i);
  });

  // The setting is stored (and defaults to on) regardless of licensing, so it
  // has to be ANDed with a registered provider — otherwise plans without AI were
  // promised metadata that never gets generated.
  it('hides the AI variant when no provider is registered, even with the setting on', async () => {
    server.use(buildSettingsHandler(true, false));

    const { user } = render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);
    await screen.findByRole('combobox');

    await user.click(await screen.findByRole('button', { name: 'Replace this file' }));

    await screen.findByText(/Current content will be permanently replaced/i);
    expect(
      screen.queryByText(/AI will generate new metadata after upload/i)
    ).not.toBeInTheDocument();
  });

  // A GIF passes the drawer's `image/*` check that renders this button, but the
  // AI provider's allowlist skips it, so the promise would not be kept.
  it('hides the AI variant for an image the AI provider cannot read', async () => {
    server.use(buildSettingsHandler(true));

    const { user } = render(
      <AssetDetails
        asset={{ ...baseAsset, mime: 'image/gif', ext: '.gif' } as AssetWithPopulatedCreatedBy}
        closeDetails={jest.fn()}
      />
    );
    await screen.findByRole('combobox');

    await user.click(await screen.findByRole('button', { name: 'Replace this file' }));

    await screen.findByText(/Current content will be permanently replaced/i);
    expect(
      screen.queryByText(/AI will generate new metadata after upload/i)
    ).not.toBeInTheDocument();
  });
});

describe('AssetDetails RBAC gating', () => {
  beforeEach(() => {
    server.use(buildFoldersHandler(), buildSettingsHandler());
  });

  const withoutAction = (action: string) => ({
    providerOptions: {
      permissions: (defaults: Array<{ action: string }>) =>
        defaults.filter((permission) => permission.action !== action),
    },
  });

  it('hides every mutating action and disables the fields without assets.update', async () => {
    render(
      <AssetDetails asset={baseAsset} closeDetails={jest.fn()} />,
      withoutAction('plugin::upload.assets.update')
    );

    const nameInput = await screen.findByDisplayValue('photo.png');
    await waitFor(() => expect(nameInput).toBeDisabled());
    expect(screen.getByDisplayValue('A caption')).toBeDisabled();
    expect(screen.getByDisplayValue('A photo')).toBeDisabled();

    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete this file' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Crop' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Replace this file' })).not.toBeInTheDocument();

    // Read-scoped actions survive.
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument();
  });

  it('drops the footer bar entirely when no footer action is permitted', async () => {
    render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />, {
      providerOptions: {
        permissions: (defaults: Array<{ action: string }>) =>
          defaults.filter(
            (permission) =>
              ![
                'plugin::upload.assets.update',
                'plugin::upload.assets.download',
                'plugin::upload.assets.copy-link',
              ].includes(permission.action)
          ),
      },
    });

    const nameInput = await screen.findByDisplayValue('photo.png');
    await waitFor(() => expect(nameInput).toBeDisabled());

    for (const name of ['Save changes', 'Delete this file', 'Copy link', 'Download']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('hides the download action without assets.download', async () => {
    render(
      <AssetDetails asset={baseAsset} closeDetails={jest.fn()} />,
      withoutAction('plugin::upload.assets.download')
    );

    await screen.findByDisplayValue('photo.png');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Download' })).not.toBeInTheDocument()
    );
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete this file' })).toBeInTheDocument();
  });

  it('hides the copy link action without assets.copy-link', async () => {
    render(
      <AssetDetails asset={baseAsset} closeDetails={jest.fn()} />,
      withoutAction('plugin::upload.assets.copy-link')
    );

    await screen.findByDisplayValue('photo.png');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Copy link' })).not.toBeInTheDocument()
    );
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument();
  });
});

describe('Replace media placement', () => {
  beforeEach(() => {
    server.use(buildFoldersHandler(), buildSettingsHandler());
  });

  const pdfAsset = {
    ...baseAsset,
    name: 'report.pdf',
    ext: '.pdf',
    mime: 'application/pdf',
  } as AssetWithPopulatedCreatedBy;

  // Replace used to live in the preview overlay, which is image-gated, so it was
  // unavailable for anything that is not an image. In the footer it is gated on
  // `canUpdate` alone.
  it('offers Replace on a non-image asset, where Crop does not apply', async () => {
    render(<AssetDetails asset={pdfAsset} closeDetails={jest.fn()} />);

    expect(await screen.findByRole('button', { name: 'Replace this file' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Crop' })).not.toBeInTheDocument();
  });

  it('still offers Replace alongside Crop on an image', async () => {
    render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);

    expect(await screen.findByRole('button', { name: 'Replace this file' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Crop' })).toBeInTheDocument();
  });

  it('offers only the same type in the file picker', async () => {
    render(<AssetDetails asset={pdfAsset} closeDetails={jest.fn()} />);

    await screen.findByRole('button', { name: 'Replace this file' });

    // The server pins the replacement to the old extension, so a cross-type pick
    // would leave the bytes and the URL disagreeing.
    expect(document.querySelector('input[type="file"]')).toHaveAttribute(
      'accept',
      'application/pdf'
    );
  });
});

describe('icon button tooltips', () => {
  beforeEach(() => {
    server.use(buildFoldersHandler(), buildSettingsHandler());
  });

  // Every action in the drawer is icon-only, so the label is the only thing
  // naming it. All were already wired for accessibility; they just passed
  // `withTooltip={false}`, so a sighted user got no hover hint. Crop is in here
  // too, even though it sits on the preview rather than in the footer — being
  // the only icon button without a hint was the inconsistency.
  it.each([['Replace this file'], ['Delete this file'], ['Copy link'], ['Download'], ['Crop']])(
    'shows a tooltip on hover for %s',
    async (label) => {
      const { user } = render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);

      const button = await screen.findByRole('button', { name: label });
      await user.hover(button);

      expect(await screen.findByRole('tooltip')).toHaveTextContent(label);
    }
  );

  it('keeps the buttons reachable by their accessible name', async () => {
    render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);

    // Enabling the tooltip must not move the accessible name onto the tooltip
    // element and leave the button unnamed.
    for (const label of [
      'Replace this file',
      'Delete this file',
      'Copy link',
      'Download',
      'Crop',
    ]) {
      expect(await screen.findByRole('button', { name: label })).toBeInTheDocument();
    }
  });
});

/* -------------------------------------------------------------------------------------------------
 * Controlled drawer
 * -----------------------------------------------------------------------------------------------*/

describe('AssetDetailsDrawer (controlled)', () => {
  beforeEach(() => {
    server.use(
      buildFoldersHandler(),
      buildSettingsHandler(),
      http.get('/upload/files/:id', ({ params }) =>
        HttpResponse.json(
          params.id === '2'
            ? { ...baseAsset, id: 2, name: 'other.png', url: '/uploads/other.png' }
            : baseAsset
        )
      )
    );
  });

  // No `?assetId=` in the URL: the prop alone drives it.
  it('opens on the given asset', async () => {
    render(<AssetDetailsDrawer assetId={1} onClose={jest.fn()} />);

    expect(await screen.findByRole('dialog')).toHaveAttribute('data-state', 'open');
    expect(await screen.findByRole('heading', { name: 'photo.png' })).toBeInTheDocument();
  });

  // jsdom runs no slide-out, so the portal drops the closed panel at once.
  it('closes once the parent clears the asset', async () => {
    const { rerender } = render(<AssetDetailsDrawer assetId={1} onClose={jest.fn()} />);

    await screen.findByRole('dialog');

    rerender(<AssetDetailsDrawer assetId={null} onClose={jest.fn()} />);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('switches to another asset when the parent changes it', async () => {
    const { rerender } = render(<AssetDetailsDrawer assetId={1} onClose={jest.fn()} />);

    await screen.findByRole('heading', { name: 'photo.png' });

    rerender(<AssetDetailsDrawer assetId={2} onClose={jest.fn()} />);

    expect(await screen.findByRole('heading', { name: 'other.png' })).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveAttribute('data-state', 'open');
  });

  // The editor is portaled out of the panel: its Escape is the editor's alone
  it('closes only the crop editor on Escape, not the drawer', async () => {
    const onClose = jest.fn();
    const { user } = render(<AssetDetailsDrawer assetId={1} onClose={onClose} />);

    await user.click(await screen.findByRole('button', { name: 'Crop' }));
    await screen.findByRole('button', { name: 'Apply' });

    await user.keyboard('{Escape}');

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Apply' })).not.toBeInTheDocument()
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveAttribute('data-state', 'open');
  });
});

/* -------------------------------------------------------------------------------------------------
 * Focus on close
 * -----------------------------------------------------------------------------------------------*/

describe('AssetDetailsDrawer focus on close', () => {
  beforeEach(() => {
    server.use(
      buildFoldersHandler(),
      buildSettingsHandler(),
      http.get('/upload/files/:id', () => HttpResponse.json(baseAsset))
    );
  });

  // Stands in for a host: a button that opens the drawer, as a card or a
  // field's edit button does.
  const Host = () => {
    const [assetId, setAssetId] = React.useState<number | null>(null);

    return (
      <>
        <button type="button" onClick={() => setAssetId(1)}>
          Open details
        </button>
        <input aria-label="Elsewhere" />
        <AssetDetailsDrawer assetId={assetId} onClose={() => setAssetId(null)} />
      </>
    );
  };

  const openFromButton = async () => {
    const result = render(<Host />);
    const opener = screen.getByRole('button', { name: 'Open details' });

    await result.user.click(opener);
    await screen.findByRole('heading', { name: 'photo.png' });

    return { ...result, opener };
  };

  it.each([
    [
      'the close button',
      async (user: ReturnType<typeof render>['user']) => {
        await user.click(screen.getByRole('button', { name: 'Close' }));
      },
    ],
    [
      'Escape',
      async (user: ReturnType<typeof render>['user']) => {
        await user.keyboard('{Escape}');
      },
    ],
  ])('gives focus back to what opened it when closed from %s', async (_label, close) => {
    const { user, opener } = await openFromButton();

    expect(opener).not.toHaveFocus();
    await close(user);

    await waitFor(() => expect(opener).toHaveFocus());
  });

  // Pressing another control is how the user dismissed it, and where they went.
  it('leaves focus where the user moved it', async () => {
    const { user } = await openFromButton();
    const elsewhere = screen.getByRole('textbox', { name: 'Elsewhere' });

    await user.click(elsewhere);

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'photo.png' })).not.toBeInTheDocument()
    );
    expect(elsewhere).toHaveFocus();
  });
});

/* -------------------------------------------------------------------------------------------------
 * Unsaved changes
 * -----------------------------------------------------------------------------------------------*/

describe('AssetDetailsDrawer unsaved changes', () => {
  beforeEach(() => {
    server.use(
      buildFoldersHandler(),
      buildSettingsHandler(),
      http.get('/upload/files/:id', () => HttpResponse.json(baseAsset))
    );
  });

  const renderDirtyDrawer = async (onClose = jest.fn()) => {
    const result = render(
      <>
        <div data-testid="page-background">Background</div>
        <AssetDetailsDrawer assetId={1} onClose={onClose} />
      </>
    );

    const drawer = await screen.findByRole('dialog');
    const caption = await screen.findByRole('textbox', { name: 'Caption' });
    // The field starts disabled until the RBAC check resolves.
    await waitFor(() => expect(caption).toBeEnabled());
    await result.user.clear(caption);
    await result.user.type(caption, 'Edited caption');

    return { ...result, onClose, drawer, caption };
  };

  // Closing belongs to the parent: the drawer asks it, and stays open until told.
  it('asks the parent to close, without confirming, when nothing was edited', async () => {
    const onClose = jest.fn();
    const { user } = render(<AssetDetailsDrawer assetId={1} onClose={onClose} />);

    await screen.findByRole('textbox', { name: 'Caption' });
    await user.click(screen.getByRole('button', { name: 'Close' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveAttribute('data-state', 'open');
  });

  it.each([
    [
      'the close button',
      async ({ user }: { user: ReturnType<typeof render>['user'] }) => {
        await user.click(screen.getByRole('button', { name: 'Close' }));
      },
    ],
    [
      'Escape',
      async ({ user }: { user: ReturnType<typeof render>['user'] }) => {
        await user.keyboard('{Escape}');
      },
    ],
    [
      'a press outside the panel',
      async ({ user }: { user: ReturnType<typeof render>['user'] }) => {
        await user.click(screen.getByTestId('page-background'));
      },
    ],
  ])('asks before closing from %s with unsaved edits', async (_label, close) => {
    const { user, onClose } = await renderDirtyDrawer();

    await close({ user });

    expect(await screen.findByRole('alertdialog')).toHaveTextContent(/unsaved changes/i);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps the drawer and the edits when the user cancels', async () => {
    const { user, onClose, drawer, caption } = await renderDirtyDrawer();

    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(onClose).not.toHaveBeenCalled();
    expect(drawer).toHaveAttribute('data-state', 'open');
    expect(caption).toHaveValue('Edited caption');
  });

  it('closes when the user confirms', async () => {
    const { user, onClose } = await renderDirtyDrawer();

    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(await screen.findByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  // The edits went with the form: an error panel in its place has nothing to
  // lose, so closing it must not ask.
  it('stops asking once the edited form is gone', async () => {
    server.use(http.get('/upload/files/404', () => new HttpResponse(null, { status: 404 })));
    const { user, onClose, rerender } = await renderDirtyDrawer();

    rerender(
      <>
        <div data-testid="page-background">Background</div>
        <AssetDetailsDrawer assetId={404} onClose={onClose} />
      </>
    );
    await screen.findByText('Failed to load file details.');
    await user.click(screen.getByRole('button', { name: 'Close' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  // Saved edits are no longer unsaved, and stay on screen, even before the
  // refetched asset lands.
  it('closes without asking right after a save', async () => {
    const saved = { ...baseAsset, caption: 'Edited caption' };
    let releaseRefetch = () => {};
    const refetchGate = new Promise<void>((resolve) => {
      releaseRefetch = resolve;
    });
    let gets = 0;
    server.use(
      http.put('/upload/files/:id', () => HttpResponse.json(saved)),
      http.get('/upload/files/:id', async () => {
        gets += 1;
        if (gets > 1) {
          await refetchGate;
          return HttpResponse.json(saved);
        }
        return HttpResponse.json(baseAsset);
      })
    );
    const { user, onClose, caption } = await renderDirtyDrawer();

    const save = screen.getByRole('button', { name: 'Save changes' });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await screen.findByText('File updated');
    expect(caption).toHaveValue('Edited caption');
    // The in-drawer toast brings its own "Close"; the panel's comes first.
    await user.click(screen.getAllByRole('button', { name: 'Close' })[0]);

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);
    releaseRefetch();
  });

  // With the URL wrapper every close path is a navigation, which <Blocker>
  // guards: the drawer must not ask on top of it.
  it('asks only once when closing the URL-driven drawer', async () => {
    const { user } = render(<AssetDetailsDrawerFromUrl />, {
      initialEntries: ['/?assetId=1'],
    });

    const caption = await screen.findByRole('textbox', { name: 'Caption' });
    await waitFor(() => expect(caption).toBeEnabled());
    await user.clear(caption);
    await user.type(caption, 'Edited caption');

    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(await screen.findByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

/* -------------------------------------------------------------------------------------------------
 * Outside-click dismissal
 * -----------------------------------------------------------------------------------------------*/

describe('AssetDetailsDrawer outside-click dismissal', () => {
  beforeEach(() => {
    server.use(
      buildFoldersHandler(),
      buildSettingsHandler(),
      http.get('/upload/files/:id', () => HttpResponse.json(baseAsset))
    );
  });

  // jsdom runs no slide-out, so the portal drops a closing panel at once: the
  // "closed" checks below read the state attribute off the detached node.
  const renderOpenDrawer = async () => {
    const result = render(
      <>
        {/* Plain page background. */}
        <div data-testid="page-background">Background</div>
        {/* Stands in for a grid card/table row, whose click switches the drawer. */}
        <div data-testid="other-asset" {...ASSET_DETAILS_TRIGGER_PROPS}>
          Other asset
          {/* Its own controls, which act on the item rather than opening it. */}
          <span {...ASSET_ITEM_CONTROL_PROPS}>
            <button
              type="button"
              role="checkbox"
              aria-checked="false"
              data-testid="item-checkbox"
            />
            <button type="button" data-testid="item-actions">
              Actions
            </button>
          </span>
        </div>
        {/* The list's own controls, which dismiss it like any other outside press. */}
        <button type="button" data-testid="toolbar-button">
          Sort
        </button>
        <button type="button" role="checkbox" aria-checked="false" data-testid="select-all" />
        <input data-testid="search" aria-label="Search" />
        <div role="menuitem" data-testid="menu-option">
          Name (A to Z)
        </div>
        <AssetDetailsDrawerFromUrl />
      </>,
      { initialEntries: ['/?assetId=1'] }
    );

    const drawer = await screen.findByRole('dialog');
    expect(drawer).toHaveAttribute('data-state', 'open');

    return { ...result, drawer };
  };

  it('closes when the pointer goes down on the page background', async () => {
    const { user, drawer } = await renderOpenDrawer();

    await user.click(screen.getByTestId('page-background'));

    await waitFor(() => expect(drawer).toHaveAttribute('data-state', 'closed'));
  });

  // A right-click is contextual — and on the assets background it opens the
  // create menu, so dismissing here would fire two outcomes from one press.
  it.each([
    ['a right-click', 2],
    ['a middle-click', 1],
  ])('stays open on %s outside the panel', async (_label, button) => {
    const { drawer } = await renderOpenDrawer();

    fireEvent.pointerDown(screen.getByTestId('page-background'), { button });

    await waitFor(() => expect(drawer).toHaveAttribute('data-state', 'open'));
  });

  // The primary button must still dismiss — the guard is about which button,
  // not about disabling dismissal.
  it('still closes on a primary-button press outside the panel', async () => {
    const { drawer } = await renderOpenDrawer();

    fireEvent.pointerDown(screen.getByTestId('page-background'), { button: 0 });

    await waitFor(() => expect(drawer).toHaveAttribute('data-state', 'closed'));
  });

  // Anywhere behind the panel dismisses it, controls included — pressing one is
  // still leaving the drawer.
  it.each([
    ['a toolbar button', 'toolbar-button'],
    ['the select-all checkbox', 'select-all'],
    ['the search field', 'search'],
    ['an option in a menu portaled out of the page', 'menu-option'],
  ])('closes when the pointer goes down on %s', async (_label, testId) => {
    const { user, drawer } = await renderOpenDrawer();

    await user.click(screen.getByTestId(testId));

    await waitFor(() => expect(drawer).toHaveAttribute('data-state', 'closed'));
  });

  it('stays open when the pointer goes down inside the panel', async () => {
    const { user, drawer } = await renderOpenDrawer();

    await user.click(await screen.findByRole('button', { name: 'Copy link' }));

    expect(drawer).toHaveAttribute('data-state', 'open');
  });

  // Dismissing on the pointerdown would turn switching assets into a
  // close-then-reopen round trip.
  it('stays open when the pointer goes down on another asset', async () => {
    const { user, drawer } = await renderOpenDrawer();

    await user.click(screen.getByTestId('other-asset'));

    expect(drawer).toHaveAttribute('data-state', 'open');
  });

  // The card is exempt because its click switches the drawer — but its checkbox
  // selects the asset and stops that click, so nothing switches and it closes.
  it.each([
    ["the asset's own checkbox", 'item-checkbox'],
    ["the asset's own actions menu", 'item-actions'],
  ])('closes when the pointer goes down on %s', async (_label, testId) => {
    const { user, drawer } = await renderOpenDrawer();

    await user.click(screen.getByTestId(testId));

    await waitFor(() => expect(drawer).toHaveAttribute('data-state', 'closed'));
  });

  // The delete confirmation is portaled to the body but rendered from inside
  // the drawer, so Radix treats it as "inside".
  it('stays open while interacting with a dialog opened from inside it', async () => {
    const { user, drawer } = await renderOpenDrawer();

    await user.click(await screen.findByRole('button', { name: 'Delete this file' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(drawer).toHaveAttribute('data-state', 'open');
  });

  // The press happened inside, so there's no outside pointerdown to act on.
  it('stays open when a drag started inside the panel ends outside it', async () => {
    const { drawer } = await renderOpenDrawer();

    const title = await screen.findByRole('heading', { name: 'photo.png' });
    fireEvent.pointerDown(title);
    fireEvent.pointerUp(screen.getByTestId('page-background'));

    expect(drawer).toHaveAttribute('data-state', 'open');
  });
});

describe('AssetDetails | read-only', () => {
  beforeEach(() => {
    server.use(
      http.get('/upload/folders', () =>
        HttpResponse.json({
          data: [
            { id: 1, name: 'Central', pathId: 1, path: '/1', readOnly: true },
            { id: 2, name: 'Second', pathId: 2, path: '/2' },
          ],
        })
      ),
      buildSettingsHandler()
    );
  });

  it('offers no read-only folder as a new location', async () => {
    const { user } = render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);

    await user.click(await screen.findByRole('combobox'));

    expect(await screen.findByRole('option', { name: 'Second' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Central' })).not.toBeInTheDocument();
  });

  it('keeps listing the read-only folder the file is in, after another one is picked', async () => {
    const { user } = render(
      <AssetDetails asset={{ ...baseAsset, folder: 1 }} closeDetails={jest.fn()} />
    );

    await user.click(await screen.findByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'Second' }));
    await user.click(screen.getByRole('combobox'));

    expect(await screen.findByRole('option', { name: 'Central' })).toBeInTheDocument();
  });

  it('offers no "Save as copy" of a crop when the copy would land in a read-only folder', async () => {
    server.use(
      http.get('/upload/folders/:id', () =>
        HttpResponse.json({
          data: { id: 1, name: 'Central', pathId: 1, path: '/1', readOnly: true },
        })
      )
    );

    const { user } = render(
      <AssetDetails asset={{ ...baseAsset, folder: 1 }} closeDetails={jest.fn()} />
    );

    await user.click(await screen.findByRole('button', { name: 'Crop' }));

    expect(await screen.findByRole('button', { name: 'Apply' })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Save as copy' })).not.toBeInTheDocument()
    );
  });

  it('cannot change a read-only file', async () => {
    render(<AssetDetails asset={{ ...baseAsset, readOnly: true }} closeDetails={jest.fn()} />);

    const select = await screen.findByRole('combobox');
    // Let `useRBAC` commit `assets.update`, which would enable the form
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(select).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByDisplayValue('photo.png')).toBeDisabled();
  });

  it('says why a read-only file cannot be changed, in the header and as text', async () => {
    const reason = 'Central files are managed in the Control center.';
    server.use(
      // The route answers the file itself, not `{ data }`
      http.get('/upload/files/:id', () =>
        HttpResponse.json({ ...baseAsset, readOnly: true, readOnlyReason: reason })
      )
    );

    render(<AssetDetailsDrawer assetId={1} onClose={jest.fn()} />);

    expect(await screen.findByRole('heading', { name: 'photo.png' })).toBeInTheDocument();
    // The lock next to the title carries the reason for screen readers and on hover
    expect(screen.getByRole('img', { name: reason })).toBeInTheDocument();
    // The same reason in plain text, for keyboard and touch users
    expect(screen.getByTestId('asset-read-only-reason')).toHaveTextContent(reason);
  });

  it('falls back to a generic sentence when the plugin gives no reason', async () => {
    render(<AssetDetails asset={{ ...baseAsset, readOnly: true }} closeDetails={jest.fn()} />);

    expect(await screen.findByText('This file is read-only.')).toBeInTheDocument();
  });

  it('shows no reason for a writable file', async () => {
    render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);

    await screen.findByRole('combobox');
    expect(screen.queryByTestId('asset-read-only-reason')).not.toBeInTheDocument();
  });
});

describe('AssetDetails | plugin fields', () => {
  const spaceFieldMounted = jest.fn();

  /**
   * Sets `{ space: 'france' }` when clicked, clears it with its second button, and shows its props
   * and its server error
   */
  const SpaceField = ({
    value,
    error,
    onChange,
    disabled,
    entityId,
    parentFolderId,
  }: FormFieldsProps) => {
    React.useEffect(() => {
      spaceFieldMounted();
    }, []);

    return (
      <>
        <button type="button" disabled={disabled} onClick={() => onChange({ space: 'france' })}>
          {`Space of ${entityId} in ${parentFolderId ?? 'home'}: ${JSON.stringify(value ?? null)}`}
        </button>
        <button type="button" disabled={disabled} onClick={() => onChange(undefined)}>
          Clear space
        </button>
        {error ? <p>{`Space error: ${JSON.stringify(error)}`}</p> : null}
      </>
    );
  };

  const spaces = [{ pluginId: 'spaces', Component: SpaceField }];

  const withFields = (
    fields: FormFieldsArgs[],
    permissions?: (defaults: Array<{ action: string }>) => Array<{ action: string }>
  ) => ({
    providerOptions: {
      formFields: {
        get: (form: string) => (form === 'upload-file' ? fields : []),
        replaces: () => false,
      } as never,
      permissions,
    },
  });

  const findSpaceField = async (name: string | RegExp = /^Space of 1/) => {
    const field = await screen.findByRole('button', { name });
    // The field starts disabled until the RBAC check resolves.
    await waitFor(() => expect(field).toBeEnabled());

    return field;
  };

  const pluginError = (pluginId: string, message: string, path: string[] = []) =>
    HttpResponse.json(
      {
        error: {
          status: 400,
          name: 'ValidationError',
          message,
          details: {
            errors: [{ path: ['plugins', pluginId, ...path], message, name: 'ValidationError' }],
          },
        },
      },
      { status: 400 }
    );

  beforeEach(() => {
    spaceFieldMounted.mockClear();
    server.use(buildFoldersHandler(), buildSettingsHandler());
  });

  it('renders nothing more without a plugin field', async () => {
    render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />);

    await screen.findByDisplayValue('A photo');

    expect(screen.queryByRole('button', { name: /^Space of/ })).not.toBeInTheDocument();
  });

  it('shows the field below Alternative text, with the asset and its folder', async () => {
    render(
      <AssetDetails asset={{ ...baseAsset, folder: 2 }} closeDetails={jest.fn()} />,
      withFields(spaces)
    );

    const field = await findSpaceField('Space of 1 in 2: null');

    expect(
      screen.getByRole('textbox', { name: 'Alternative text' }).compareDocumentPosition(field)
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('gives the field the folder picked in Location before save', async () => {
    const { user } = render(
      <AssetDetails asset={baseAsset} closeDetails={jest.fn()} />,
      withFields(spaces)
    );

    await findSpaceField('Space of 1 in home: null');
    await user.click(screen.getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'Second' }));

    expect(
      await screen.findByRole('button', { name: 'Space of 1 in 2: null' })
    ).toBeInTheDocument();
  });

  it('turns on Save for a change of the plugin field alone, and sends it under plugins', async () => {
    const updateRequest = captureUpdateRequest();
    render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />, withFields(spaces));

    const saveButton = await screen.findByRole('button', { name: 'Save changes' });
    fireEvent.click(await findSpaceField());

    await waitFor(() => expect(saveButton).toBeEnabled());
    fireEvent.click(saveButton);

    const captured = await updateRequest;
    expect(JSON.parse(captured.body.get('plugins') as string)).toEqual({
      spaces: { space: 'france' },
    });
    expect(JSON.parse(captured.body.get('fileInfo') as string)).toEqual({
      name: 'photo.png',
      caption: 'A caption',
      alternativeText: 'A photo',
      folder: null,
    });
  });

  it('sends no plugins while no plugin set a value', async () => {
    const updateRequest = captureUpdateRequest();
    const { user } = render(
      <AssetDetails asset={baseAsset} closeDetails={jest.fn()} />,
      withFields(spaces)
    );

    await findSpaceField();
    const caption = screen.getByRole('textbox', { name: 'Caption' });
    await user.clear(caption);
    await user.type(caption, 'Edited');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    const captured = await updateRequest;
    expect(captured.body.has('plugins')).toBe(false);
  });

  it('loads the saved value again after a save', async () => {
    captureUpdateRequest();
    render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />, withFields(spaces));

    fireEvent.click(await findSpaceField());
    await screen.findByRole('button', { name: 'Space of 1 in home: {"space":"france"}' });
    expect(spaceFieldMounted).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await screen.findByText('File updated');
    // Mounted again with no value, so the plugin loads what it saved
    expect(await screen.findByRole('button', { name: 'Space of 1 in home: null' })).toBeEnabled();
    expect(spaceFieldMounted).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('loads the saved value again after a save of core fields alone', async () => {
    captureUpdateRequest();
    const { user } = render(
      <AssetDetails asset={baseAsset} closeDetails={jest.fn()} />,
      withFields(spaces)
    );

    await findSpaceField();
    expect(spaceFieldMounted).toHaveBeenCalledTimes(1);
    const caption = screen.getByRole('textbox', { name: 'Caption' });
    await user.clear(caption);
    await user.type(caption, 'Edited');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await screen.findByText('File updated');
    // A plugin can change its value in afterSave, also when the save sent none
    await waitFor(() => expect(spaceFieldMounted).toHaveBeenCalledTimes(2));
  });

  it('is no longer changed once the plugin clears the value it set', async () => {
    render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />, withFields(spaces));

    const saveButton = await screen.findByRole('button', { name: 'Save changes' });
    fireEvent.click(await findSpaceField());
    await waitFor(() => expect(saveButton).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: 'Clear space' }));

    expect(
      await screen.findByRole('button', { name: 'Space of 1 in home: null' })
    ).toBeInTheDocument();
    expect(saveButton).toBeDisabled();
  });

  it('shows the error of a plugin under its field, not in the toast, until the value changes', async () => {
    server.use(http.put('/upload/files/:id', () => pluginError('spaces', 'Unknown space')));
    render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />, withFields(spaces));

    fireEvent.click(await findSpaceField());
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Space error: "Unknown space"')).toBeInTheDocument();
    expect(screen.queryByText('Unknown space')).not.toBeInTheDocument();
    expect(screen.queryByText('Failed to update the file.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Space of 1/ }));

    await waitFor(() =>
      expect(screen.queryByText('Space error: "Unknown space"')).not.toBeInTheDocument()
    );
  });

  it('puts the error of a nested plugin value under its field', async () => {
    server.use(
      http.put('/upload/files/:id', () => pluginError('spaces', 'Pick a space', ['space']))
    );
    render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />, withFields(spaces));

    fireEvent.click(await findSpaceField());
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Space error: {"space":"Pick a space"}')).toBeInTheDocument();
  });

  it('shows the error of a plugin without a field in the toast', async () => {
    server.use(http.put('/upload/files/:id', () => pluginError('audit', 'Not allowed here')));
    render(<AssetDetails asset={baseAsset} closeDetails={jest.fn()} />, withFields(spaces));

    fireEvent.click(await findSpaceField());
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Not allowed here')).toBeInTheDocument();
    expect(screen.queryByText(/^Space error/)).not.toBeInTheDocument();
  });

  it('disables the field without assets.update', async () => {
    render(
      <AssetDetails asset={baseAsset} closeDetails={jest.fn()} />,
      withFields(spaces, (defaults: Array<{ action: string }>) =>
        defaults.filter((permission) => permission.action !== 'plugin::upload.assets.update')
      )
    );

    const field = await screen.findByRole('button', { name: /^Space of 1/ });
    await waitFor(() => expect(screen.getByDisplayValue('photo.png')).toBeDisabled());

    expect(field).toBeDisabled();
  });

  it('disables the field of a read-only file', async () => {
    render(
      <AssetDetails asset={{ ...baseAsset, readOnly: true }} closeDetails={jest.fn()} />,
      withFields(spaces)
    );

    const field = await screen.findByRole('button', { name: /^Space of 1/ });
    // Let `useRBAC` commit `assets.update`, which would enable the form
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(field).toBeDisabled();
  });

  it('shows the field in the drawer a media field opens, and asks before closing with its change unsaved', async () => {
    server.use(http.get('/upload/files/:id', () => HttpResponse.json(baseAsset)));
    const onClose = jest.fn();
    const { user } = render(
      <AssetDetailsDrawer assetId={1} onClose={onClose} />,
      withFields(spaces)
    );

    fireEvent.click(await findSpaceField());
    await user.click(screen.getAllByRole('button', { name: 'Close' })[0]);

    expect(await screen.findByRole('alertdialog')).toHaveTextContent(/unsaved changes/i);
    expect(onClose).not.toHaveBeenCalled();
  });
});
