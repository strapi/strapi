import { useState } from 'react';

import { adminApi, Form } from '@strapi/admin/strapi-admin';
import { within } from '@testing-library/react';
import { render, screen, server, waitFor, fireEvent, act } from '@tests/utils';
import { http, HttpResponse } from 'msw';

import {
  uploadFileViaXHR,
  UploadAbortedError,
  UploadFileError,
} from '../../../services/uploadFileViaXHR';
import { uploadProgressReducer } from '../../../store/uploadProgress';
import { MediaLibraryInput } from '../MediaLibraryInput';

import type { File as AssetFile } from '../../../../../shared/contracts/files';

const mockUploadFromUrls = jest.fn();

jest.mock('../../../services/api', () => {
  const actual = jest.requireActual('../../../services/api');

  return {
    ...actual,
    useUploadFromUrlsMutation: () => [mockUploadFromUrls],
  };
});

jest.mock('../../../services/uploadFileViaXHR', () => ({
  ...jest.requireActual('../../../services/uploadFileViaXHR'),
  uploadFileViaXHR: jest.fn(),
}));

const mockUploadFileViaXHR = uploadFileViaXHR as jest.MockedFunction<typeof uploadFileViaXHR>;

const mockPermissions = {
  isLoading: false,
  canRead: true,
  canCreate: true,
  canUpdate: true,
  canDownload: true,
  canCopyLink: true,
};

jest.mock('../../../hooks/useMediaLibraryPermissions', () => ({
  useMediaLibraryPermissions: () => mockPermissions,
}));

const mockTrackUsage = jest.fn();

jest.mock('../../../hooks/useTracking', () => ({
  ...jest.requireActual('../../../hooks/useTracking'),
  useTracking: () => ({ trackUsage: mockTrackUsage }),
}));

// The real crop editor produces the cropped file through a canvas, which jsdom lacks.
jest.mock('../../../pages/Assets/components/AssetDetails/AssetCropEditor', () => ({
  AssetCropEditor: ({ onApply }: { onApply: (file: File, focalPoint: object) => void }) => (
    <button
      type="button"
      onClick={() =>
        onApply(new File(['cropped'], 'cropped.png', { type: 'image/png' }), { x: 50, y: 50 })
      }
    >
      Apply
    </button>
  ),
}));

jest.mock('../../../pages/Assets/hooks/useInfiniteScrollSentinel', () => {
  const { useRef } = jest.requireActual('react');

  return { useInfiniteScrollSentinel: () => useRef(null) };
});

const asset = (id: number, name: string): AssetFile =>
  ({
    id,
    name,
    mime: 'image/png',
    ext: '.png',
    url: `/uploads/${name}`,
    hash: `hash_${id}`,
    size: 10,
    provider: 'local',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }) as AssetFile;

const image = (name: string) => new File(['x'], name, { type: 'image/png' });

/**
 * Finds the element whose whole text is `text`, for text split across child
 * elements (such as the parts of an asset's subtitle). Its ancestors also hold
 * the asset's name, so only the line itself matches.
 */
const getByTextContent = (text: string) =>
  screen.getByText((_, element) => element?.textContent === text);

interface PendingRequest {
  name: string;
  fileInfo: Record<string, unknown>;
  signal: AbortSignal;
  resolve: (file: AssetFile) => void;
  reject: (error: Error) => void;
}

/**
 * Every request the upload pool sends, held until the test settles it. Each
 * one rejects on its own when its signal aborts, as the real XHR helper does.
 */
let requests: PendingRequest[] = [];

const nextId = (() => {
  let id = 100;
  return () => {
    id += 1;
    return id;
  };
})();

const request = (name: string) => {
  const found = requests.find((pending) => pending.name === name);

  if (!found) {
    throw new Error(`No upload request for ${name}`);
  }

  return found;
};

const settle = async (name: string, outcome: 'complete' | 'fail' = 'complete') => {
  await act(async () => {
    if (outcome === 'complete') {
      request(name).resolve(asset(nextId(), name));
    } else {
      request(name).reject(new UploadFileError('Server error'));
    }
  });
};

// The harness store has no `uploadProgress` slice (the plugin registers it at
// runtime), and overriding `reducer` replaces the whole map.
const storeConfig = {
  reducer: {
    [adminApi.reducerPath]: adminApi.reducer,
    admin_app: (state = { token: 'test-token' }) => state,
    uploadProgress: uploadProgressReducer,
  },
};

const renderInput = (
  props: Partial<React.ComponentProps<typeof MediaLibraryInput>> = {},
  initialValues: Record<string, unknown> = {}
) =>
  render(<MediaLibraryInput name="cover" label="Cover" {...props} />, {
    providerOptions: { storeConfig },
    renderOptions: {
      wrapper: ({ children }) => (
        <Form onSubmit={jest.fn()} method="POST" initialValues={initialValues}>
          {children}
        </Form>
      ),
    },
  });

const getDropZone = () => screen.getByText('Drag & drop an asset here');

const dropFiles = (files: globalThis.File[]) => {
  fireEvent.drop(getDropZone(), {
    dataTransfer: { files, types: ['Files'] },
  });
};

const submitUrls = async (user: ReturnType<typeof render>['user'], urls: string) => {
  await user.click(screen.getByRole('button', { name: 'Add asset' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Upload from URL' }));
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: urls } });
  // Not `user.click`: user-event submits through `form.requestSubmit(submitter)`,
  // which jsdom does not implement, so the form would never submit.
  fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
};

describe('<MediaLibraryInput /> (Content Manager)', () => {
  // jsdom has no object URLs; uploads preview the picked file through them.
  const { createObjectURL, revokeObjectURL } = URL;
  const { matchMedia } = window;

  /** jsdom matches no media query, which reads as the narrowest phone. */
  const setViewportWidth = (viewportWidth: number) => {
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: viewportWidth >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0),
      media: query,
      onchange: null,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      addListener: jest.fn(),
      removeListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));
  };

  beforeAll(() => {
    URL.createObjectURL = jest.fn(() => 'blob:preview');
    URL.revokeObjectURL = jest.fn();
  });

  afterAll(() => {
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    window.matchMedia = matchMedia;
  });

  beforeEach(() => {
    setViewportWidth(1440);
    requests = [];
    mockUploadFromUrls.mockReset();
    Object.assign(mockPermissions, { isLoading: false, canRead: true, canCreate: true });

    mockUploadFileViaXHR.mockReset();
    mockUploadFileViaXHR.mockImplementation(
      (_url, _token, formData, signal) =>
        new Promise((resolve, reject) => {
          const file = formData.get('files') as globalThis.File;
          signal.addEventListener('abort', () => reject(new UploadAbortedError()));
          requests.push({
            name: file.name,
            fileInfo: JSON.parse(formData.get('fileInfo') as string),
            signal,
            resolve: resolve as (file: AssetFile) => void,
            reject,
          });
        })
    );
  });

  describe('single field', () => {
    it('shows only the drop zone while empty', () => {
      renderInput();

      expect(getDropZone()).toBeInTheDocument();
    });

    it('shows the asset it holds, with no drop zone', () => {
      renderInput({}, { cover: asset(1, 'one.png') });

      expect(screen.getByText('one.png')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Copy link to one.png' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove one.png' })).toBeInTheDocument();
      expect(screen.queryByText('Drag & drop an asset here')).not.toBeInTheDocument();
    });

    it('shows the type, dimensions and size of the asset under its name', () => {
      renderInput({}, { cover: { ...asset(1, 'one.png'), width: 800, height: 600 } });

      expect(getByTextContent('PNG - 800×600 - 10.0KB')).toBeInTheDocument();
    });

    it('shows no line under the name when nothing is known about the file', () => {
      renderInput({}, { cover: { ...asset(1, 'file'), ext: undefined, size: 0 } });

      expect(screen.getByText('file')).toBeInTheDocument();
      expect(screen.queryByText(/KB|×| -/)).not.toBeInTheDocument();
    });

    it('shows the upload in progress, then the uploaded asset', async () => {
      renderInput();

      dropFiles([image('photo.png')]);

      await waitFor(() => expect(requests).toHaveLength(1));
      expect(screen.getByText('photo.png')).toBeInTheDocument();
      expect(screen.getByText('Uploading...')).toBeInTheDocument();
      expect(screen.getByRole('progressbar')).toBeInTheDocument();

      await settle('photo.png');

      expect(screen.queryByText('Uploading...')).not.toBeInTheDocument();
      expect(screen.getByText('photo.png')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove photo.png' })).toBeInTheDocument();
    });

    it('uploads to the Media Library root', async () => {
      renderInput();

      dropFiles([image('photo.png')]);

      await waitFor(() => expect(requests).toHaveLength(1));
      // No current folder in an entry form: uploads land at the root.
      expect(request('photo.png').fileInfo).toEqual({
        name: 'photo.png',
        caption: null,
        alternativeText: null,
        folder: null,
      });
    });

    it('replaces the asset it held', async () => {
      renderInput({}, { cover: asset(1, 'old.png') });

      // The drop zone is gone once the field holds an asset; the device picker
      // is the way to replace it.
      // eslint-disable-next-line testing-library/no-node-access
      const input = document.querySelector('input[type="file"]') as HTMLInputElement;
      fireEvent.change(input, { target: { files: [image('new.png')] } });

      await waitFor(() => expect(requests).toHaveLength(1));
      await settle('new.png');

      expect(screen.getByText('new.png')).toBeInTheDocument();
      expect(screen.queryByText('old.png')).not.toBeInTheDocument();
    });

    it('refuses a multi-file drop, and uploads nothing', async () => {
      renderInput();

      dropFiles([image('one.png'), image('two.png')]);

      expect(await screen.findByText('This field accepts only one file.')).toBeInTheDocument();
      expect(mockUploadFileViaXHR).not.toHaveBeenCalled();
    });

    it('cancels an upload from its row', async () => {
      const { user } = renderInput();

      dropFiles([image('photo.png')]);
      await waitFor(() => expect(requests).toHaveLength(1));

      await user.click(screen.getByRole('button', { name: 'Cancel upload of photo.png' }));

      expect(request('photo.png').signal.aborted).toBe(true);
      expect(screen.queryByText('photo.png')).not.toBeInTheDocument();
      expect(getDropZone()).toBeInTheDocument();
    });

    it('keeps a failed upload on the field until it is removed', async () => {
      const { user } = renderInput();

      dropFiles([image('photo.png')]);
      await waitFor(() => expect(requests).toHaveLength(1));
      await settle('photo.png', 'fail');

      expect(screen.getByText('photo.png')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Remove' }));

      expect(screen.queryByText('photo.png')).not.toBeInTheDocument();
      expect(getDropZone()).toBeInTheDocument();
    });

    it('retries a failed upload and adds it once it lands', async () => {
      const { user } = renderInput();

      dropFiles([image('photo.png')]);
      await waitFor(() => expect(requests).toHaveLength(1));
      await settle('photo.png', 'fail');

      requests = [];
      await user.click(screen.getByRole('button', { name: 'Retry' }));

      await waitFor(() => expect(requests).toHaveLength(1));
      expect(screen.getByText('Uploading...')).toBeInTheDocument();

      await settle('photo.png');

      expect(screen.getByRole('button', { name: 'Remove photo.png' })).toBeInTheDocument();
    });

    it('copies the link of the asset', async () => {
      const { user } = renderInput({}, { cover: asset(1, 'one.png') });
      const writeText = jest.spyOn(navigator.clipboard, 'writeText');

      await user.click(screen.getByRole('button', { name: 'Copy link to one.png' }));

      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('/uploads/one.png'));
      expect(await screen.findByText('Link copied.')).toBeInTheDocument();
    });

    it('opens the asset details when editing the asset', async () => {
      server.use(http.get('/upload/files/:id', () => HttpResponse.json(asset(1, 'one.png'))));
      const { user } = renderInput({}, { cover: asset(1, 'one.png') });

      await user.click(screen.getByRole('button', { name: 'Edit one.png' }));

      const drawer = await screen.findByRole('dialog', { name: 'File details' });
      expect(await within(drawer).findByRole('heading', { name: 'one.png' })).toBeInTheDocument();
    });

    it('does not allow editing or removing the asset when the field is disabled', () => {
      renderInput({ disabled: true }, { cover: asset(1, 'one.png') });

      expect(screen.getByRole('button', { name: 'Edit one.png' })).toHaveAttribute(
        'aria-disabled',
        'true'
      );
      expect(screen.getByRole('button', { name: 'Remove one.png' })).toHaveAttribute(
        'aria-disabled',
        'true'
      );
    });

    it('keeps the disabled actions as bare icons, not grey plates', () => {
      renderInput({ disabled: true }, { cover: asset(1, 'one.png') });

      for (const name of ['Edit one.png', 'Remove one.png']) {
        const style = window.getComputedStyle(screen.getByRole('button', { name }));
        expect(style.backgroundColor).toBe('transparent');
        expect(style.borderColor).toBe('transparent');
      }
    });

    it('removes the asset', async () => {
      const { user } = renderInput({}, { cover: asset(1, 'one.png') });

      await user.click(screen.getByRole('button', { name: 'Remove one.png' }));

      expect(screen.queryByText('one.png')).not.toBeInTheDocument();
      expect(getDropZone()).toBeInTheDocument();
    });
  });

  describe('without read access to the Media Library', () => {
    beforeEach(() => {
      mockPermissions.canRead = false;
    });

    it('does not offer to edit the asset of a single field', () => {
      renderInput({}, { cover: asset(1, 'one.png') });

      expect(screen.queryByRole('button', { name: 'Edit one.png' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove one.png' })).toBeInTheDocument();
    });

    it('does not offer to edit an asset from its menu', async () => {
      const { user } = renderInput(
        { attribute: { multiple: true } },
        { cover: [asset(1, 'one.png')] }
      );

      await user.click(screen.getByRole('button', { name: 'More actions for one.png' }));

      expect(await screen.findByRole('menuitem', { name: 'Remove' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Edit' })).not.toBeInTheDocument();
    });
  });

  it('opens nothing when the drop zone is clicked', async () => {
    const click = jest.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    const { user } = renderInput();

    await user.click(getDropZone());

    expect(click).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    click.mockRestore();
  });

  describe('multiple field', () => {
    const multiple = { attribute: { multiple: true } };

    // A repeatable component collapsed mid-upload unmounts its fields.
    const CollapsibleInput = () => {
      const [isOpen, setIsOpen] = useState(true);

      return (
        <>
          <button type="button" onClick={() => setIsOpen((open) => !open)}>
            Toggle
          </button>
          {isOpen && <MediaLibraryInput name="cover" label="Cover" {...multiple} />}
        </>
      );
    };

    const renderCollapsibleInput = () =>
      render(<CollapsibleInput />, {
        providerOptions: { storeConfig },
        renderOptions: {
          wrapper: ({ children }) => (
            <Form onSubmit={jest.fn()} method="POST" initialValues={{}}>
              {children}
            </Form>
          ),
        },
      });

    it('shows only the drop zone while empty', () => {
      renderInput(multiple);

      expect(getDropZone()).toBeInTheDocument();
    });

    it('shows one card per asset, followed by the drop zone', () => {
      renderInput(multiple, { cover: [asset(1, 'one.png'), asset(2, 'two.png')] });

      expect(screen.getByText('one.png')).toBeInTheDocument();
      expect(screen.getByText('two.png')).toBeInTheDocument();
      expect(getDropZone()).toBeInTheDocument();
    });

    it('shows the type, dimensions and size of each asset under its name', () => {
      renderInput(multiple, {
        cover: [{ ...asset(1, 'one.png'), width: 800, height: 600 }, asset(2, 'two.png')],
      });

      expect(getByTextContent('PNG - 800×600 - 10.0KB')).toBeInTheDocument();
      expect(getByTextContent('PNG - 10.0KB')).toBeInTheDocument();
    });

    it('keeps each part of the line whole, so a narrow card wraps it instead of cutting the size', () => {
      renderInput(multiple, {
        cover: [{ ...asset(1, 'one.png'), width: 800, height: 600, size: 2300 }],
      });

      expect(screen.getByText('PNG -')).toBeInTheDocument();
      expect(screen.getByText('800×600 -')).toBeInTheDocument();
      expect(screen.getByText('2.3MB')).toBeInTheDocument();
    });

    it('adds each file as it lands, keeping the assets already there', async () => {
      const { user } = renderInput(multiple, { cover: [asset(1, 'one.png')] });

      dropFiles([image('first.png'), image('second.png')]);
      await waitFor(() => expect(requests).toHaveLength(1));

      await settle('first.png');
      await waitFor(() => expect(requests).toHaveLength(2));

      expect(
        screen.getByRole('button', { name: 'More actions for first.png' })
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Cancel upload of second.png' })
      ).toBeInTheDocument();

      await settle('second.png');

      // The row scrolls to the newest card; the asset already there is one page back.
      expect(
        screen.getByRole('button', { name: 'More actions for second.png' })
      ).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Previous slide' }));
      expect(screen.getByRole('button', { name: 'More actions for one.png' })).toBeInTheDocument();
    });

    it('shows the newest card after a drop on an empty field, even when every upload lands at once', async () => {
      let settingsServed = false;
      server.use(
        http.get('/upload/settings', () => {
          settingsServed = true;
          return HttpResponse.json({ data: { concurrentUploadRequests: 3 } });
        })
      );
      const { user } = renderInput(multiple);
      await waitFor(() => expect(settingsServed).toBe(true));

      dropFiles([image('first.png'), image('second.png'), image('third.png')]);
      await waitFor(() => expect(requests).toHaveLength(3));
      // All at once: the field goes from its upload cards to its assets in one render.
      await act(async () => {
        ['first.png', 'second.png', 'third.png'].forEach((name) =>
          request(name).resolve(asset(nextId(), name))
        );
      });

      // The row ends on the last file of the drop; the first one is a page back.
      expect(
        screen.getByRole('button', { name: 'More actions for third.png' })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'More actions for first.png' })
      ).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Previous slide' }));
      expect(
        screen.getByRole('button', { name: 'More actions for first.png' })
      ).toBeInTheDocument();
    });

    it('keeps both batches when a second drop lands while the first is still uploading', async () => {
      renderInput(multiple);

      dropFiles([image('first.png')]);
      await waitFor(() => expect(requests).toHaveLength(1));
      dropFiles([image('second.png')]);

      await settle('first.png');
      await waitFor(() => expect(requests).toHaveLength(2));
      await settle('second.png');

      expect(
        screen.getByRole('button', { name: 'More actions for first.png' })
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'More actions for second.png' })
      ).toBeInTheDocument();
    });

    it('attaches an upload that completes after the input remounts', async () => {
      const { user } = renderCollapsibleInput();

      dropFiles([image('first.png'), image('second.png')]);
      await waitFor(() => expect(requests).toHaveLength(1));

      await user.click(screen.getByRole('button', { name: 'Toggle' }));
      await settle('first.png');
      await waitFor(() => expect(requests).toHaveLength(2));
      await user.click(screen.getByRole('button', { name: 'Toggle' }));

      expect(
        screen.getByRole('button', { name: 'More actions for first.png' })
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Cancel upload of second.png' })
      ).toBeInTheDocument();

      await settle('second.png');

      expect(
        screen.getByRole('button', { name: 'More actions for second.png' })
      ).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: /^More actions for/ })).toHaveLength(2);
    });

    it('adds every file of a URL upload to the assets already there', async () => {
      mockUploadFromUrls.mockReturnValue({
        unwrap: () =>
          Promise.resolve({
            data: [asset(9, 'one.png'), asset(10, 'two.png')],
            errors: [],
          }),
      });

      const { user } = renderInput(multiple, { cover: [asset(1, 'held.png')] });

      await submitUrls(user, 'https://example.com/one.png\nhttps://example.com/two.png');

      expect(
        await screen.findByRole('button', { name: 'More actions for two.png' })
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'More actions for one.png' })).toBeInTheDocument();

      // The row scrolls to the newest card; the asset already there is one page back.
      await user.click(screen.getByRole('button', { name: 'Previous slide' }));
      expect(screen.getByRole('button', { name: 'More actions for held.png' })).toBeInTheDocument();
    });

    it('keeps a device upload that lands while a URL upload is in flight on a collapsed input', async () => {
      let resolveUrlUpload: (result: { data: AssetFile[]; errors: never[] }) => void = () => {};
      mockUploadFromUrls.mockReturnValue({
        unwrap: () =>
          new Promise((resolve) => {
            resolveUrlUpload = resolve;
          }),
      });

      const { user } = renderCollapsibleInput();

      await submitUrls(user, 'https://example.com/from-url.png');
      await waitFor(() => expect(mockUploadFromUrls).toHaveBeenCalledTimes(1));

      dropFiles([image('first.png')]);
      await waitFor(() => expect(requests).toHaveLength(1));

      await user.click(screen.getByRole('button', { name: 'Toggle' }));
      await settle('first.png');
      await act(async () => {
        resolveUrlUpload({ data: [asset(9, 'from-url.png')], errors: [] });
      });
      await user.click(screen.getByRole('button', { name: 'Toggle' }));

      expect(
        screen.getByRole('button', { name: 'More actions for first.png' })
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'More actions for from-url.png' })
      ).toBeInTheDocument();
    });

    it('cancels one upload without stopping the others', async () => {
      const { user } = renderInput({ attribute: { multiple: true } });

      dropFiles([image('first.png'), image('second.png')]);
      await waitFor(() => expect(requests).toHaveLength(1));

      await user.click(screen.getByRole('button', { name: 'Cancel upload of first.png' }));

      expect(request('first.png').signal.aborted).toBe(true);
      await waitFor(() => expect(requests).toHaveLength(2));
      await settle('second.png');

      expect(screen.queryByText('first.png')).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'More actions for second.png' })
      ).toBeInTheDocument();
    });

    it('shows a failed upload with retry and remove', async () => {
      renderInput(multiple);

      dropFiles([image('photo.png')]);
      await waitFor(() => expect(requests).toHaveLength(1));
      await settle('photo.png', 'fail');

      expect(screen.getByRole('button', { name: 'Retry uploading photo.png' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove photo.png' })).toBeInTheDocument();
    });

    it('refuses a file the field does not allow, and uploads nothing', async () => {
      renderInput({ attribute: { multiple: true, allowedTypes: ['images'] } });

      dropFiles([new File(['x'], 'notes.pdf', { type: 'application/pdf' })]);

      expect(await screen.findByText(/You can't upload this type of file/)).toBeInTheDocument();
      expect(mockUploadFileViaXHR).not.toHaveBeenCalled();
    });

    it('uploads the allowed files of a mixed drop and warns about the rest', async () => {
      renderInput({ attribute: { multiple: true, allowedTypes: ['images'] } });

      dropFiles([image('photo.png'), new File(['x'], 'notes.pdf', { type: 'application/pdf' })]);

      await waitFor(() => expect(requests).toHaveLength(1));
      expect(requests[0].name).toBe('photo.png');
      expect(await screen.findByText(/You can't upload this type of file/)).toBeInTheDocument();
    });

    describe('with an .ogg file, which browsers report as audio/ogg whatever it holds', () => {
      const ogg = (name: string) => new File(['x'], name, { type: 'audio/ogg' });

      const settleAs = async (name: string, mime: string) => {
        await act(async () => {
          request(name).resolve({ ...asset(nextId(), name), mime, ext: '.ogg' });
        });
      };

      it('uploads it to a videos field and attaches it once stored as a video', async () => {
        renderInput({ attribute: { allowedTypes: ['videos'] } });

        dropFiles([ogg('clip.ogg')]);

        await waitFor(() => expect(requests).toHaveLength(1));
        await settleAs('clip.ogg', 'video/ogg');

        expect(screen.getByRole('button', { name: 'Remove clip.ogg' })).toBeInTheDocument();
      });

      it('leaves it off a videos field when stored as audio, and says so', async () => {
        renderInput({ attribute: { allowedTypes: ['videos'] } });

        dropFiles([ogg('song.ogg')]);

        await waitFor(() => expect(requests).toHaveLength(1));
        await settleAs('song.ogg', 'audio/ogg');

        expect(
          await screen.findByText(
            'song.ogg was added to the Media Library, but this field only accepts videos.'
          )
        ).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Remove song.ogg' })).not.toBeInTheDocument();
      });

      it('still refuses it on an images field, and uploads nothing', async () => {
        renderInput({ attribute: { multiple: true, allowedTypes: ['images'] } });

        dropFiles([ogg('clip.ogg')]);

        expect(await screen.findByText(/You can't upload this type of file/)).toBeInTheDocument();
        expect(mockUploadFileViaXHR).not.toHaveBeenCalled();
      });

      it('names every file of the drop it leaves off in a single warning', async () => {
        renderInput({ attribute: { multiple: true, allowedTypes: ['videos'] } });

        dropFiles([ogg('one.ogg'), ogg('two.ogg')]);

        await waitFor(() => expect(requests).toHaveLength(1));
        await settleAs('one.ogg', 'audio/ogg');
        await waitFor(() => expect(requests).toHaveLength(2));
        await settleAs('two.ogg', 'audio/ogg');

        expect(
          await screen.findByText(
            'one.ogg, two.ogg were added to the Media Library, but this field only accepts videos.'
          )
        ).toBeInTheDocument();
        expect(screen.queryByText(/^one\.ogg was added/)).not.toBeInTheDocument();
      });
    });

    it('uploads an .ogv to an audios field and attaches it once stored as audio', async () => {
      renderInput({ attribute: { allowedTypes: ['audios'] } });

      dropFiles([new File(['x'], 'song.ogv', { type: 'video/ogg' })]);

      await waitFor(() => expect(requests).toHaveLength(1));
      await act(async () => {
        request('song.ogv').resolve({ ...asset(nextId(), 'song.ogv'), mime: 'audio/ogg' });
      });

      expect(screen.getByRole('button', { name: 'Remove song.ogv' })).toBeInTheDocument();
    });

    describe('with a file the browser gives no mime', () => {
      const typeless = (name: string) => new File(['x'], name, { type: '' });

      const settleAs = async (name: string, mime: string) => {
        await act(async () => {
          request(name).resolve({ ...asset(nextId(), name), mime });
        });
      };

      it('uploads it to a videos field and attaches it once stored as a video', async () => {
        renderInput({ attribute: { allowedTypes: ['videos'] } });

        dropFiles([typeless('clip')]);

        await waitFor(() => expect(requests).toHaveLength(1));
        await settleAs('clip', 'video/mp4');

        expect(screen.getByRole('button', { name: 'Remove clip' })).toBeInTheDocument();
      });

      it('leaves it off a videos field when stored as something else, and says so', async () => {
        renderInput({ attribute: { allowedTypes: ['videos'] } });

        dropFiles([typeless('notes')]);

        await waitFor(() => expect(requests).toHaveLength(1));
        await settleAs('notes', 'application/pdf');

        expect(
          await screen.findByText(
            'notes was added to the Media Library, but this field only accepts videos.'
          )
        ).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Remove notes' })).not.toBeInTheDocument();
      });
    });

    it('removes an asset from its menu', async () => {
      const { user } = renderInput(multiple, {
        cover: [asset(1, 'one.png'), asset(2, 'two.png')],
      });

      await user.click(screen.getByRole('button', { name: 'More actions for one.png' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Remove' }));

      expect(screen.queryByText('one.png')).not.toBeInTheDocument();
      expect(screen.getByText('two.png')).toBeInTheDocument();
    });

    it('opens the asset details from its menu', async () => {
      const { user } = renderInput(multiple, { cover: [asset(1, 'one.png')] });

      await user.click(screen.getByRole('button', { name: 'More actions for one.png' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));

      expect(await screen.findByRole('dialog')).toBeInTheDocument();
    });

    it('pages through the assets when they do not fit on one row', async () => {
      const assets = [1, 2, 3].map((id) => asset(id, `asset-${id}.png`));
      const { user } = renderInput(multiple, { cover: assets });

      // Two cards at most, whatever the width.
      expect(screen.getByText('asset-1.png')).toBeInTheDocument();
      expect(screen.getByText('asset-2.png')).toBeInTheDocument();
      expect(screen.queryByText('asset-3.png')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Previous slide' })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Next slide' }));

      expect(screen.queryByText('asset-1.png')).not.toBeInTheDocument();
      expect(screen.getByText('asset-3.png')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Next slide' })).not.toBeInTheDocument();
      expect(getDropZone()).toBeInTheDocument();
    });

    it.each([
      [4, 1],
      [6, 1],
      [8, 1],
      [12, 2],
    ])('shows as many cards as a %i/12 field allows (%i)', (layoutSize, visible) => {
      const assets = [1, 2, 3].map((id) => asset(id, `asset-${id}.png`));
      renderInput({ ...multiple, layoutSize }, { cover: assets });

      expect(screen.getAllByRole('button', { name: /^More actions for/ })).toHaveLength(visible);
      expect(getDropZone()).toBeInTheDocument();
    });

    it.each([
      ['a tablet-sized', 600],
      ['a phone-sized', 400],
    ])('shows one card at a time on %s screen', (_, viewportWidth) => {
      setViewportWidth(viewportWidth);
      const assets = [1, 2, 3].map((id) => asset(id, `asset-${id}.png`));
      renderInput({ ...multiple, layoutSize: 12 }, { cover: assets });

      expect(screen.getAllByRole('button', { name: /^More actions for/ })).toHaveLength(1);
      expect(getDropZone()).toBeInTheDocument();
    });

    describe('on a narrow field', () => {
      const { ResizeObserver: OriginalResizeObserver } = window;

      beforeAll(() => {
        // A third of the form: room for one card, not for a card and the tile.
        window.ResizeObserver = class {
          callback: ResizeObserverCallback;

          constructor(callback: ResizeObserverCallback) {
            this.callback = callback;
          }

          observe() {
            this.callback(
              [{ contentRect: { width: 197 } } as ResizeObserverEntry],
              this as unknown as ResizeObserver
            );
          }

          unobserve() {}

          disconnect() {}
        };
      });

      afterAll(() => {
        window.ResizeObserver = OriginalResizeObserver;
      });

      it('shows one card at a time, with the drop zone below', async () => {
        const { user } = renderInput(multiple, {
          cover: [asset(1, 'one.png'), asset(2, 'two.png')],
        });

        expect(screen.getByText('one.png')).toBeInTheDocument();
        expect(screen.queryByText('two.png')).not.toBeInTheDocument();
        expect(getDropZone()).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Next slide' }));

        expect(screen.getByText('two.png')).toBeInTheDocument();
        expect(screen.queryByText('one.png')).not.toBeInTheDocument();
      });
    });

    describe('on a full-width field narrower than two cards, measured after the first render', () => {
      const { ResizeObserver: OriginalResizeObserver } = window;

      beforeAll(() => {
        // A full-width field inside a component: the layout allows two cards, the
        // measured row only one. The browser reports the size after the commit.
        window.ResizeObserver = class {
          callback: ResizeObserverCallback;

          constructor(callback: ResizeObserverCallback) {
            this.callback = callback;
          }

          observe() {
            setTimeout(() =>
              this.callback(
                [{ contentRect: { width: 400 } } as ResizeObserverEntry],
                this as unknown as ResizeObserver
              )
            );
          }

          unobserve() {}

          disconnect() {}
        };
      });

      afterAll(() => {
        window.ResizeObserver = OriginalResizeObserver;
      });

      it('shows the newest file of a drop on an empty field while it uploads', async () => {
        renderInput({ ...multiple, layoutSize: 12 });

        dropFiles([image('first.png'), image('second.png'), image('third.png')]);
        await waitFor(() => expect(requests).toHaveLength(1));

        // Once measured, the row holds one card: the newest.
        await waitFor(() =>
          expect(
            screen.queryByRole('button', { name: 'Cancel upload of second.png' })
          ).not.toBeInTheDocument()
        );
        expect(
          screen.getByRole('button', { name: 'Cancel upload of third.png' })
        ).toBeInTheDocument();
        expect(requests).toHaveLength(1);
      });

      it('opens an entry on its first asset', async () => {
        renderInput(
          { ...multiple, layoutSize: 12 },
          { cover: [asset(1, 'one.png'), asset(2, 'two.png')] }
        );

        // Measured: one card per row, so the second asset is a page away.
        expect(await screen.findByRole('button', { name: 'Next slide' })).toBeInTheDocument();
        expect(
          screen.getByRole('button', { name: 'More actions for one.png' })
        ).toBeInTheDocument();
        expect(
          screen.queryByRole('button', { name: 'More actions for two.png' })
        ).not.toBeInTheDocument();
      });
    });

    it('uploads the files chosen from the hidden picker', async () => {
      renderInput(multiple);

      // eslint-disable-next-line testing-library/no-node-access
      const input = document.querySelector('input[type="file"]') as HTMLInputElement;
      const file = image('picked.png');

      // jsdom's `files` is a plain stub, so a naive one would not reproduce the
      // browser: there, `files` is live and assigning `value` empties it in place.
      // Wiring the setter to clear the list is what makes this test able to fail.
      const fileList: globalThis.File[] = [file];
      Object.defineProperty(input, 'files', {
        configurable: true,
        get: () => fileList,
      });
      Object.defineProperty(input, 'value', {
        configurable: true,
        get: () => (fileList.length > 0 ? 'C:\\fakepath\\picked.png' : ''),
        // Emptied in place, as the browser does: a handler that kept a reference
        // to the list before the reset now sees it drained.
        set: () => {
          fileList.length = 0;
        },
      });
      fireEvent.change(input);

      await waitFor(() => expect(requests).toHaveLength(1));
      expect(screen.getByText('picked.png')).toBeInTheDocument();
    });
  });

  describe('Add asset menu', () => {
    const openMenu = async (user: ReturnType<typeof renderInput>['user']) => {
      await user.click(screen.getByRole('button', { name: 'Add asset' }));
    };

    it('offers browse and both upload paths when the user can create', async () => {
      const { user } = renderInput({ attribute: { multiple: true } });

      await openMenu(user);

      expect(await screen.findByRole('menuitem', { name: 'Browse library' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: 'Upload from device' })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: 'Upload from URL' })).toBeInTheDocument();
    });

    it('opens the asset picker from "Browse library"', async () => {
      const { user } = renderInput({ attribute: { multiple: true } });

      await openMenu(user);
      await user.click(await screen.findByRole('menuitem', { name: 'Browse library' }));

      const dialog = await screen.findByRole('dialog', { name: 'Add asset for Cover' });
      expect(within(dialog).getByRole('tab', { name: 'Browse assets' })).toBeInTheDocument();
    });

    it('offers browse only when the user cannot create', async () => {
      mockPermissions.canCreate = false;
      const { user } = renderInput({ attribute: { multiple: true } });

      await openMenu(user);

      expect(await screen.findByRole('menuitem', { name: 'Browse library' })).toBeInTheDocument();
      expect(
        screen.queryByRole('menuitem', { name: 'Upload from device' })
      ).not.toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Upload from URL' })).not.toBeInTheDocument();
    });

    it('offers upload only when the user cannot read the Media Library', async () => {
      mockPermissions.canRead = false;
      const { user } = renderInput({ attribute: { multiple: true } });

      await openMenu(user);

      expect(
        await screen.findByRole('menuitem', { name: 'Upload from device' })
      ).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Browse library' })).not.toBeInTheDocument();
    });

    it('hides the trigger when the user can neither read nor create', () => {
      mockPermissions.canRead = false;
      mockPermissions.canCreate = false;
      renderInput({ attribute: { multiple: true } });

      expect(screen.queryByRole('button', { name: 'Add asset' })).not.toBeInTheDocument();
    });

    it('shows every entry disabled while permissions are still loading', async () => {
      // `useRBAC` starts at isLoading with every flag false.
      mockPermissions.isLoading = true;
      mockPermissions.canRead = false;
      mockPermissions.canCreate = false;
      const { user } = renderInput({ attribute: { multiple: true } });

      await openMenu(user);

      for (const name of ['Browse library', 'Upload from device', 'Upload from URL']) {
        const item = await screen.findByRole('menuitem', { name });
        expect(item).toHaveAttribute('aria-disabled', 'true');
        // neutral500: the label greys out along with its icon.
        expect(window.getComputedStyle(item).color).toBe('rgb(142, 142, 169)');
      }
    });

    it('opens the device file picker from "Upload from device"', async () => {
      const clickSpy = jest.spyOn(HTMLInputElement.prototype, 'click');
      const { user } = renderInput({ attribute: { multiple: true } });

      await openMenu(user);
      await user.click(await screen.findByRole('menuitem', { name: 'Upload from device' }));

      expect(clickSpy).toHaveBeenCalled();
      clickSpy.mockRestore();
    });

    it('opens the URL dialog from "Upload from URL", and uploads to the root', async () => {
      mockUploadFromUrls.mockReturnValue({
        unwrap: () => Promise.resolve({ data: [asset(9, 'from-url.png')], errors: [] }),
      });

      const { user } = renderInput({ attribute: { multiple: true } });

      await openMenu(user);
      await user.click(await screen.findByRole('menuitem', { name: 'Upload from URL' }));

      const urlField = await screen.findByRole('textbox');
      // `fireEvent.change` rather than `user.type`: the textarea is controlled,
      // and one change event is what the component actually reads.
      fireEvent.change(urlField, { target: { value: 'https://example.com/from-url.png' } });
      expect(urlField).toHaveValue('https://example.com/from-url.png');

      // Not `user.click`: user-event submits through `form.requestSubmit(submitter)`,
      // which jsdom does not implement, so the form would never submit.
      fireEvent.click(screen.getByRole('button', { name: 'Upload' }));

      await waitFor(() => expect(mockUploadFromUrls).toHaveBeenCalledTimes(1));
      expect(mockUploadFromUrls.mock.calls[0][0]).toMatchObject({
        urls: ['https://example.com/from-url.png'],
        folderId: null,
      });

      expect(await screen.findByText('from-url.png')).toBeInTheDocument();
    });

    it('renders the label unbolded and the chevron in the label colour', () => {
      renderInput({ attribute: { multiple: true } });

      const trigger = screen.getByRole('button', { name: 'Add asset' });

      // The design system paints button icons with its own per-variant
      // "svg path { fill }", so the chevron needs the fill set explicitly or it
      // stays the default grey while the label turns primary.
      // eslint-disable-next-line testing-library/no-node-access
      const chevron = trigger.querySelector('svg path');
      expect(chevron).not.toBeNull();
      // primary600
      expect(window.getComputedStyle(chevron!).fill).toBe('#4945ff');

      const label = within(trigger).getByText('Add asset');
      expect(window.getComputedStyle(label).fontWeight).toBe('400');
    });

    it('disables the trigger on a disabled field', () => {
      renderInput({ disabled: true, attribute: { multiple: true } });

      const trigger = screen.getByRole('button', { name: 'Add asset' });
      expect(trigger).toHaveAttribute('aria-disabled', 'true');

      // Still a greyed-out link, not the design system's grey button.
      const style = window.getComputedStyle(trigger);
      expect(style.backgroundColor).toBe('transparent');
      expect(style.borderColor).toBe('transparent');
    });

    it('does not upload from a URL once the user can no longer upload', async () => {
      const { user, rerender } = renderInput({ attribute: { multiple: true } });

      await openMenu(user);
      await user.click(await screen.findByRole('menuitem', { name: 'Upload from URL' }));
      fireEvent.change(await screen.findByRole('textbox'), {
        target: { value: 'https://example.com/from-url.png' },
      });

      Object.assign(mockPermissions, { canCreate: false });
      rerender(<MediaLibraryInput name="cover" label="Cover" attribute={{ multiple: true }} />);

      fireEvent.click(screen.getByRole('button', { name: 'Upload' }));

      await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument());
      expect(mockUploadFromUrls).not.toHaveBeenCalled();
    });

    it('replaces the asset of a single field with the file of its URL', async () => {
      mockUploadFromUrls.mockReturnValue({
        unwrap: () => Promise.resolve({ data: [asset(9, 'from-url.png')], errors: [] }),
      });

      const { user } = renderInput({}, { cover: asset(1, 'held.png') });

      await submitUrls(user, 'https://example.com/from-url.png');

      expect(await screen.findByText('from-url.png')).toBeInTheDocument();
      expect(screen.queryByText('held.png')).not.toBeInTheDocument();
    });

    it('says a URL file the field does not accept was added to the library', async () => {
      mockUploadFromUrls.mockReturnValue({
        unwrap: () =>
          Promise.resolve({
            data: [asset(9, 'photo.png'), { ...asset(10, 'notes.pdf'), mime: 'application/pdf' }],
            errors: [],
          }),
      });

      const { user } = renderInput({ attribute: { multiple: true, allowedTypes: ['images'] } });

      await openMenu(user);
      await user.click(await screen.findByRole('menuitem', { name: 'Upload from URL' }));
      fireEvent.change(await screen.findByRole('textbox'), {
        target: { value: 'https://example.com/photo.png\nhttps://example.com/notes.pdf' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Upload' }));

      expect(
        await screen.findByText(
          'notes.pdf was added to the Media Library, but this field only accepts images.'
        )
      ).toBeInTheDocument();
      expect(screen.getByText('photo.png')).toBeInTheDocument();
      expect(screen.queryByText(/You can't upload this type of file/)).not.toBeInTheDocument();
    });
  });

  it('does not upload when the field is disabled', () => {
    renderInput({ disabled: true, attribute: { multiple: true } });

    dropFiles([image('dropped.png')]);

    expect(mockUploadFileViaXHR).not.toHaveBeenCalled();
  });

  describe.each([
    ['without upload access', { canCreate: false }],
    ['while permissions are still loading', { isLoading: true, canCreate: false }],
  ])('%s', (_, permissions) => {
    beforeEach(() => {
      Object.assign(mockPermissions, permissions);
    });

    it('refuses a drop, and uploads nothing', () => {
      renderInput({ attribute: { multiple: true } });

      const dataTransfer = { files: [image('dropped.png')], types: ['Files'], dropEffect: '' };
      fireEvent.dragOver(getDropZone(), { dataTransfer });
      dropFiles([image('dropped.png')]);

      // The no-drop cursor, and no `drop` from a real browser.
      expect(dataTransfer.dropEffect).toBe('none');
      expect(mockUploadFileViaXHR).not.toHaveBeenCalled();
    });
  });

  it('accepts a drop once the user can upload', () => {
    renderInput({ attribute: { multiple: true } });

    const dataTransfer = { files: [image('dropped.png')], types: ['Files'], dropEffect: '' };
    fireEvent.dragOver(getDropZone(), { dataTransfer });

    expect(dataTransfer.dropEffect).toBe('copy');
  });
  describe('asset details drawer', () => {
    const REPLACED_AT = '2026-02-02T00:00:00.000Z';
    const version = (updatedAt: string) => `v=${new Date(updatedAt).getTime()}`;

    /**
     * A small in-memory library, so what the drawer writes is what the field,
     * the drawer and the picker read back.
     */
    const serveLibrary = (initial: AssetFile[]) => {
      const library = new Map(initial.map((file) => [file.id, file]));
      const replace = (id: number) => {
        const replaced = { ...library.get(id)!, updatedAt: REPLACED_AT };
        library.set(id, replaced);
        return HttpResponse.json(replaced);
      };

      server.use(
        http.get('*/upload/files', () =>
          HttpResponse.json({
            results: [...library.values()],
            pagination: { page: 1, pageSize: 20, pageCount: 1, total: library.size },
          })
        ),
        http.get('*/upload/files/:id', ({ params }) =>
          HttpResponse.json(library.get(Number(params.id)))
        ),
        http.post('*/upload/files/:id/replace', ({ params }) => replace(Number(params.id))),
        http.delete('*/upload/files/:id', ({ params }) => {
          library.delete(Number(params.id));
          return HttpResponse.json({ id: Number(params.id) });
        }),
        http.get('*/upload/folders', () => HttpResponse.json({ data: [] })),
        http.get('*/upload/folder-structure', () => HttpResponse.json({ data: [] }))
      );
    };

    const withAlt = (file: AssetFile) => ({ ...file, alternativeText: `${file.name} alt` });

    type User = ReturnType<typeof renderInput>['user'];

    const cardMenu = (name: string) =>
      screen.getByRole('button', { name: `More actions for ${name}` });

    /** A single field's row has an edit button; a multiple field's card has it in its menu. */
    const openDrawer = async (user: User, name: string) => {
      const editButton = screen.queryByRole('button', { name: `Edit ${name}` });
      if (editButton) {
        await user.click(editButton);
      } else {
        await user.click(cardMenu(name));
        await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
      }
      const drawer = await screen.findByRole('dialog', { name: 'File details' });
      await within(drawer).findByRole('heading', { name });
      return drawer;
    };

    const replaceInDrawer = async (user: User) => {
      await user.click(await screen.findByRole('button', { name: 'Replace this file' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Continue' }));
      const drawer = screen.getByRole('dialog', { name: 'File details' });
      // The native file picker can't be driven from jsdom: pick on the hidden input.
      // eslint-disable-next-line testing-library/no-node-access
      const fileInput = drawer.querySelector('input[type="file"]') as HTMLInputElement;
      fireEvent.change(fileInput, {
        target: { files: [new File(['new'], 'one.png', { type: 'image/png' })] },
      });
      await screen.findByText('File replaced.');
    };

    // jsdom runs no slide-out, so the closed drawer leaves the DOM at once.
    const closeDrawer = async (user: User) => {
      await user.keyboard('{Escape}');
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: 'File details' })).not.toBeInTheDocument()
      );
    };

    const rowThumbnail = (name: string) => screen.getAllByAltText(`${name} alt`)[0];

    // The picker showed the pre-replace asset because the replace went through
    // a cache the picker does not read (PR #28091 review).
    it('shows a replaced asset on the field and in the picker', async () => {
      const one = withAlt(asset(1, 'one.png'));
      serveLibrary([one]);
      const { user } = renderInput({ attribute: { multiple: true } }, { cover: [one] });

      // Seed the picker's list cache with the pre-replace asset, as browsing would.
      await user.click(screen.getByRole('button', { name: 'Add asset' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Browse library' }));
      let picker = await screen.findByRole('dialog', { name: 'Add asset for Cover' });
      await within(picker).findAllByAltText('one.png alt');
      await user.click(within(picker).getByRole('button', { name: 'Cancel' }));

      await openDrawer(user, 'one.png');
      await replaceInDrawer(user);
      await closeDrawer(user);

      expect(rowThumbnail('one.png')).toHaveAttribute(
        'src',
        expect.stringContaining(version(REPLACED_AT))
      );

      await user.click(screen.getByRole('button', { name: 'Add asset' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Browse library' }));
      picker = await screen.findByRole('dialog', { name: 'Add asset for Cover' });

      await waitFor(() =>
        expect(within(picker).getAllByAltText('one.png alt')[0]).toHaveAttribute(
          'src',
          expect.stringContaining(version(REPLACED_AT))
        )
      );
      fireEvent.mouseDown(within(picker).getByRole('tab', { name: /Selected assets/ }));
      await waitFor(() =>
        within(picker)
          .getAllByAltText('one.png alt')
          .forEach((thumbnail) =>
            expect(thumbnail).toHaveAttribute('src', expect.stringContaining(version(REPLACED_AT)))
          )
      );
    });

    // #26836: the crop reached the server, but the field only took it on
    // "Finish", so closing any other way — here Escape — left the pre-crop asset
    // on the entry.
    it('keeps a crop on a single-value field after the drawer closes', async () => {
      const one = withAlt(asset(1, 'one.png'));
      serveLibrary([one]);
      const { user } = renderInput({}, { cover: one });

      await openDrawer(user, 'one.png');
      await user.click(await screen.findByRole('button', { name: 'Crop' }));
      await user.click(await screen.findByRole('button', { name: 'Apply' }));
      await screen.findByText('File updated');
      await closeDrawer(user);

      expect(rowThumbnail('one.png')).toHaveAttribute(
        'src',
        expect.stringContaining(version(REPLACED_AT))
      );
    });

    it('takes an asset deleted from the library off the field', async () => {
      const one = asset(1, 'one.png');
      serveLibrary([one, asset(2, 'two.png')]);
      const { user } = renderInput(
        { attribute: { multiple: true } },
        { cover: [one, asset(2, 'two.png')] }
      );

      await openDrawer(user, 'one.png');
      await user.click(await screen.findByRole('button', { name: 'Delete this file' }));
      await screen.findByText(/This file cannot be recovered/i);
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

      // Poll with a text query: `waitFor` reruns its callback on every DOM change
      // the delete makes, and a role query there is slow enough in jsdom to
      // starve the delete itself past the timeout on a loaded CI runner.
      await waitFor(() => expect(screen.queryByText('one.png')).not.toBeInTheDocument());
      expect(
        screen.queryByRole('button', { name: 'More actions for one.png' })
      ).not.toBeInTheDocument();
      expect(cardMenu('two.png')).toBeInTheDocument();
    });

    it('empties a single-value field when its asset is deleted from the library', async () => {
      serveLibrary([asset(1, 'one.png')]);
      const { user } = renderInput({}, { cover: asset(1, 'one.png') });

      await openDrawer(user, 'one.png');
      await user.click(await screen.findByRole('button', { name: 'Delete this file' }));
      await screen.findByText(/This file cannot be recovered/i);
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

      // A text query to poll, as in the multiple-field case above.
      await waitFor(() => expect(screen.queryByText('one.png')).not.toBeInTheDocument());
      expect(screen.queryByRole('button', { name: 'Edit one.png' })).not.toBeInTheDocument();
    });

    // Analytics split Media Library and Content Manager usage on `location`.
    it("tags the drawer's events with the Content Manager location", async () => {
      serveLibrary([asset(1, 'one.png')]);
      mockTrackUsage.mockClear();
      const { user } = renderInput({}, { cover: asset(1, 'one.png') });

      await openDrawer(user, 'one.png');
      await replaceInDrawer(user);

      expect(mockTrackUsage).toHaveBeenCalledWith('didReplaceMedia', {
        location: 'content-manager',
      });
    });

    // The card's menu is not modal: it opens on the same press that closes the
    // drawer without edits.
    it("switches to another asset from that asset's card", async () => {
      serveLibrary([asset(1, 'one.png'), asset(2, 'two.png')]);
      const { user } = renderInput(
        { attribute: { multiple: true } },
        { cover: [asset(1, 'one.png'), asset(2, 'two.png')] }
      );

      await openDrawer(user, 'one.png');
      await user.click(cardMenu('two.png'));
      await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));

      const drawer = await screen.findByRole('dialog', { name: 'File details' });
      expect(await within(drawer).findByRole('heading', { name: 'two.png' })).toBeInTheDocument();
    });

    // The menu press is a press outside the drawer, which asks first; nothing is
    // left open behind that question.
    it("keeps unsaved edits when another card's menu is pressed", async () => {
      serveLibrary([asset(1, 'one.png'), asset(2, 'two.png')]);
      const { user } = renderInput(
        { attribute: { multiple: true } },
        { cover: [asset(1, 'one.png'), asset(2, 'two.png')] }
      );

      const drawer = await openDrawer(user, 'one.png');
      const caption = within(drawer).getByRole('textbox', { name: 'Caption' });
      await waitFor(() => expect(caption).toBeEnabled());
      await user.type(caption, 'Edited caption');

      await user.click(cardMenu('two.png'));

      expect(await screen.findByRole('alertdialog')).toHaveTextContent(/unsaved changes/i);
      expect(screen.queryByRole('menu', { hidden: true })).not.toBeInTheDocument();
      // The confirmation hides the rest of the page from assistive tech.
      expect(
        within(drawer).getByRole('heading', { name: 'one.png', hidden: true })
      ).toBeInTheDocument();
      expect(caption).toHaveValue('Edited caption');
    });

    const editCaption = async (user: User, drawer: HTMLElement) => {
      const caption = within(drawer).getByRole('textbox', { name: 'Caption' });
      await waitFor(() => expect(caption).toBeEnabled());
      await user.type(caption, 'Edited caption');
      return caption;
    };

    // Same rule as the row buttons, for the field's other ways to add assets.
    it('keeps the Add asset menu closed over unsaved edits', async () => {
      serveLibrary([asset(1, 'one.png')]);
      const { user } = renderInput(
        { attribute: { multiple: true } },
        { cover: [asset(1, 'one.png')] }
      );

      const caption = await editCaption(user, await openDrawer(user, 'one.png'));
      await user.click(screen.getByRole('button', { name: 'Add asset' }));

      expect(await screen.findByRole('alertdialog')).toHaveTextContent(/unsaved changes/i);
      expect(screen.queryByRole('menu', { hidden: true })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(screen.queryByRole('menu', { hidden: true })).not.toBeInTheDocument();
      expect(caption).toHaveValue('Edited caption');
    });

    it('closes a drawer without edits on the first Add asset press, and opens the menu on the next', async () => {
      serveLibrary([asset(1, 'one.png')]);
      const { user } = renderInput(
        { attribute: { multiple: true } },
        { cover: [asset(1, 'one.png')] }
      );

      await openDrawer(user, 'one.png');
      await user.click(screen.getByRole('button', { name: 'Add asset' }));

      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: 'File details' })).not.toBeInTheDocument()
      );
      expect(screen.queryByRole('menu', { hidden: true })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Add asset' }));

      expect(await screen.findByRole('menuitem', { name: 'Browse library' })).toBeInTheDocument();
    });

    describe('with another media field on the entry', () => {
      const renderTwoFields = () =>
        render(
          <>
            <MediaLibraryInput name="cover" label="Cover" attribute={{ multiple: true }} />
            <MediaLibraryInput name="gallery" label="Gallery" attribute={{ multiple: true }} />
          </>,
          {
            renderOptions: {
              wrapper: ({ children }) => (
                <Form
                  onSubmit={jest.fn()}
                  method="POST"
                  initialValues={{ cover: [asset(1, 'one.png')], gallery: [asset(2, 'two.png')] }}
                >
                  {children}
                </Form>
              ),
            },
          }
        );

      const editCoverAsset = async (user: User) => {
        const drawer = await openDrawer(user, 'one.png');
        return editCaption(user, drawer);
      };

      it("keeps the other field's Add asset menu closed over unsaved edits", async () => {
        serveLibrary([asset(1, 'one.png'), asset(2, 'two.png')]);
        const { user } = renderTwoFields();

        await editCoverAsset(user);
        await user.click(screen.getAllByRole('button', { name: 'Add asset' })[1]);

        expect(await screen.findByRole('alertdialog')).toHaveTextContent(/unsaved changes/i);
        expect(screen.queryByRole('menu', { hidden: true })).not.toBeInTheDocument();
      });

      it("keeps the other field's card menu closed over unsaved edits", async () => {
        serveLibrary([asset(1, 'one.png'), asset(2, 'two.png')]);
        const { user } = renderTwoFields();

        await editCoverAsset(user);
        await user.click(cardMenu('two.png'));

        expect(await screen.findByRole('alertdialog')).toHaveTextContent(/unsaved changes/i);
        expect(screen.queryByRole('menu', { hidden: true })).not.toBeInTheDocument();
        expect(screen.getAllByRole('dialog', { name: 'File details', hidden: true })).toHaveLength(
          1
        );
      });

      it("opens the other field's asset once the drawer closed cleanly", async () => {
        serveLibrary([asset(1, 'one.png'), asset(2, 'two.png')]);
        const { user } = renderTwoFields();

        await openDrawer(user, 'one.png');
        await user.click(cardMenu('two.png'));
        await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));

        const drawers = await screen.findAllByRole('dialog', { name: 'File details' });
        expect(drawers).toHaveLength(1);
        expect(
          await within(drawers[0]).findByRole('heading', { name: 'two.png' })
        ).toBeInTheDocument();
      });

      // A field that goes away — a removed component or dynamic zone entry —
      // takes its open drawer with it, and must not leave the others locked.
      it('releases the other fields when one unmounts with its drawer open', async () => {
        serveLibrary([asset(1, 'one.png'), asset(2, 'two.png')]);
        const Fields = ({ showCover }: { showCover: boolean }) => (
          <>
            {showCover ? (
              <MediaLibraryInput name="cover" label="Cover" attribute={{ multiple: true }} />
            ) : null}
            <MediaLibraryInput name="gallery" label="Gallery" attribute={{ multiple: true }} />
          </>
        );
        const { user, rerender } = render(<Fields showCover />, {
          renderOptions: {
            wrapper: ({ children }) => (
              <Form
                onSubmit={jest.fn()}
                method="POST"
                initialValues={{ cover: [asset(1, 'one.png')], gallery: [asset(2, 'two.png')] }}
              >
                {children}
              </Form>
            ),
          },
        });

        await openDrawer(user, 'one.png');
        rerender(<Fields showCover={false} />);
        await waitFor(() =>
          expect(screen.queryByRole('dialog', { name: 'File details' })).not.toBeInTheDocument()
        );

        await openDrawer(user, 'two.png');
      });
    });
  });
});
