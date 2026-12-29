import { Dispatch } from '@reduxjs/toolkit';
import { adminApi, unstable_getRequestHeaders } from '@strapi/admin/strapi-admin';

import {
  openUploadProgress,
  appendUploadFiles,
  isUploadInFlight,
  setFileUploading,
  setFileProgress,
  setFileComplete,
  setFileError,
  setFileMetadataGenerating,
  setFileMetadataResult,
  setUploadFailed,
  retryCancelledFiles,
  retryFile,
} from '../store/uploadProgress';
import { createRafBatcher } from '../utils/createRafBatcher';
import { getFilenameFromUrl } from '../utils/files';
import { getUploadTooLargeError } from '../utils/getUploadTooLargeError';

import { uploadFileViaXHR, UploadAbortedError, UploadFileError } from './uploadFileViaXHR';

import type {
  CreateFilesStream,
  CreateFilesStreamEvents,
  File as UploadedFile,
  GenerateAIMetadata,
  UploadFileInfo,
} from '../../../shared/contracts/files';
import type { FileMetadataResultStatus } from '../store/uploadProgress';

export interface UploadFilesArgs {
  formData: FormData;
  totalFiles: number;
  /**
   * How many files to upload in parallel — the `concurrentUploadRequests`
   * settings value. Defaults to 1 (sequential).
   */
  concurrency?: number;
  /** Whether AI metadata generation is enabled (a provider is registered, `aiMetadataAvailable`, and `settings.aiMetadata` is on). */
  generateAiMetadata: boolean;
  /**
   * Called for each file of this call as it finishes uploading, including files
   * a later retry uploads after the call itself has resolved.
   */
  onFileUploaded?: (file: UploadedFile) => void;
  /** Tags the batch's rows in the progress store, see `FileProgress.owner`. */
  owner?: string;
}

export interface UploadFromUrlsArgs {
  urls: string[];
  folderId: number | null;
  generateAiMetadata: boolean;
}

interface RootState {
  admin_app: {
    token?: string | null;
  };
  uploadProgress: {
    uploadId: number;
    files: Array<{
      index: number;
      name: string;
      size: number;
      status: 'pending' | 'uploading' | 'complete' | 'error' | 'cancelled';
    }>;
  };
}

/**
 * A single file plus the `fileInfo` it was queued with.
 * Retained in {@link uploadRegistry} so cancelled files can be retried without
 * the user re-selecting them. `File`/`AbortController` are non-serializable, so
 * they live here rather than in Redux.
 */
export interface UploadEntry {
  file: File;
  fileInfo: UploadFileInfo;
  onUploaded?: (file: UploadedFile) => void;
  /** Read once per drop, so a space switch cannot split the drop. An error fails the file */
  requestHeaders?: Headers | Error;
}

const readRequestHeaders = (): Headers | Error => {
  try {
    return unstable_getRequestHeaders();
  } catch (error) {
    // `unstable_getRequestHeaders` only throws `RequestHeadersError`
    return error as Error;
  }
};

// No file of a failed read was sent, so a retry reads the providers again. Each drop has
// its own error, so the new value goes to every entry of the retried drops
const rereadFailedRequestHeaders = (
  entries: UploadEntry[],
  retried: Array<UploadEntry | undefined>
) => {
  const failed = new Set<UploadEntry['requestHeaders']>(
    retried.map((entry) => entry?.requestHeaders).filter((headers) => headers instanceof Error)
  );
  if (failed.size === 0) {
    return;
  }

  const requestHeaders = readRequestHeaders();
  entries.forEach((entry) => {
    if (failed.has(entry.requestHeaders)) {
      entry.requestHeaders = requestHeaders;
    }
  });
};

/**
 * Everything a batch needs to be replayed on retry: the original entries plus the
 * flags it was started with (AI-metadata and upload concurrency). These live here
 * rather than in Redux because `retryCancelledFiles` takes no args and the page
 * that owns the settings value is not involved in the retry.
 */
interface UploadBatch {
  entries: UploadEntry[];
  generateAiMetadata: boolean;
  concurrency: number;
}

/**
 * Stores the original upload batch (keyed by uploadId) to enable retry.
 */
const uploadRegistry = new Map<number, UploadBatch>();

const registerUploadEntries = (
  uploadId: number,
  entries: UploadEntry[],
  generateAiMetadata: boolean,
  concurrency: number
) => {
  uploadRegistry.set(uploadId, { entries, generateAiMetadata, concurrency });
};

const getUploadEntries = (uploadId: number): UploadBatch | undefined => {
  return uploadRegistry.get(uploadId);
};

/**
 * Manages abort controllers for in-flight uploads.
 *
 * Design decision: Uses a Map to track uploads by their unique uploadId.
 * Redux state cannot store function references (abort controllers), RTK Query's
 * signal is only accessible within the queryFn, and the upload is triggered in
 * AssetsPage but cancelled from UploadProgressDialog.
 */
const abortControllers = new Map<number, AbortController>();

const registerAbortController = (uploadId: number, controller: AbortController) => {
  abortControllers.set(uploadId, controller);
};

const unregisterAbortController = (uploadId: number) => {
  abortControllers.delete(uploadId);
};

/**
 * One controller per file in flight, keyed by `uploadId:index`, so a single row
 * can be cancelled without stopping the rest of its batch. Files still queued
 * have no request to abort yet; they are remembered in `skippedFiles` instead
 * and dropped when a worker reaches them.
 */
const fileAbortControllers = new Map<string, AbortController>();
const skippedFiles = new Set<string>();

const getFileKey = (uploadId: number, index: number) => `${uploadId}:${index}`;

/**
 * Aborts an upload by its uploadId.
 * Called from the UploadProgressDialog when the user clicks Cancel all. Closing
 * the dialog does not abort.
 */
export const abortUpload = (uploadId: number) => {
  const controller = abortControllers.get(uploadId);
  if (controller) {
    controller.abort();
    unregisterAbortController(uploadId);
  }

  // A cancelled batch stops its workers before they reach the queued files, so
  // their skip markers would otherwise outlive it and make a retry skip them.
  for (const key of skippedFiles) {
    if (key.startsWith(`${uploadId}:`)) {
      skippedFiles.delete(key);
    }
  }
};

/**
 * Aborts one file of a batch. Pair it with `cancelFile` to mark the row, the
 * same way `abortUpload` pairs with `cancelUpload`.
 */
export const abortUploadFile = (uploadId: number, index: number) => {
  const key = getFileKey(uploadId, index);
  const controller = fileAbortControllers.get(key);

  if (controller) {
    controller.abort();
    fileAbortControllers.delete(key);
    return;
  }

  skippedFiles.add(key);
};

/**
 * The file the user picked for a row, kept so it can be previewed while it
 * uploads and replayed on retry.
 */
export const getUploadSourceFile = (uploadId: number, index: number): File | undefined =>
  getUploadEntries(uploadId)?.entries[index]?.file;

/**
 * Runs are chained per batch rather than started in parallel: a second pool
 * alongside the first would double the files in flight and make `concurrency`
 * stop meaning anything.
 */
const poolTails = new Map<number, Promise<UploadPoolResult | undefined>>();

const trackPoolRun = (uploadId: number, run: Promise<UploadPoolResult>) => {
  // Not swallowed: the caller still gets the real result from `run`.
  const tail = run.catch(() => undefined);

  poolTails.set(uploadId, tail);

  tail.then(() => {
    // Leave the entry alone if another run has queued behind us in the meantime.
    if (poolTails.get(uploadId) === tail) {
      poolTails.delete(uploadId);
    }
  });
};

/**
 * Error shape returned by upload operations.
 * Matches RTK Query's expected return type for queryFn.
 */
interface UploadError {
  name: 'UnknownError';
  message: string;
  status?: number;
}

/**
 * The store's dispatch also accepts thunks, which is what RTK Query's
 * `endpoint.initiate(...)` returns — the plain `Dispatch` action type can't express that.
 */
type AppDispatch = Dispatch &
  (<T>(thunk: T) => T extends (...args: never[]) => infer R ? R : never);

type UploadPoolResult =
  /**
   * `own` is set only by a merged leg: `data` is the whole batch so far, for the
   * next leg to chain from, while `own` is what this call uploaded.
   */
  | { data: UploadedFile[]; own?: UploadedFile[]; error?: undefined }
  | { error: UploadError; data?: undefined; own?: undefined };

/** Maps a server per-file outcome onto the row's terminal metadata status. */
const METADATA_STATUS_BY_RESULT: Record<GenerateAIMetadata.FileStatus, FileMetadataResultStatus> = {
  success: 'generated',
  skipped: 'skipped',
  error: 'failed',
};

/**
 * Re-attaches the folder an upload targeted.
 *
 * The create response is built from `db.query().create()` with no populate, so
 * it comes back without the folder relation it was just given. The list needs
 * it to tell whether a freshly uploaded asset belongs to the folder on screen.
 */
const withTargetFolder = (
  file: UploadedFile,
  folder: number | string | null | undefined
): UploadedFile => (file.folder != null ? file : { ...file, folder: folder ?? null });

/**
 * Kicks off AI metadata generation for a freshly uploaded file.
 *
 * Deliberately fire-and-forget — the caller must NOT await it:
 *  - generation for file N overlaps the upload of file N+1;
 *  - a generation failure can never affect the upload result (the upload already
 *    succeeded), which is why the promise is fully swallowed here.
 *
 * Every uploaded file is sent, including non-images: the server already classifies
 * them (`ai-metadata.generateForFiles` returns `skipped` for anything that is not
 * an image format the provider supports) and duplicating that rule here would let the two drift apart.
 * The upshot is that a non-image now reports "Metadata generation skipped" rather
 * than silently showing no metadata state at all.
 */
export const maybeGenerateMetadata = ({
  file,
  index,
  uploadId,
  enabled,
  dispatch,
}: {
  file: UploadedFile;
  index: number;
  uploadId: number;
  enabled: boolean;
  dispatch: Dispatch;
}): void => {
  if (!enabled || typeof file.id !== 'number') {
    return;
  }

  dispatch(setFileMetadataGenerating({ index, uploadId }));

  // `uploadApi` is declared below but only read at call time, long after the module
  // has finished evaluating.
  const promise = (dispatch as AppDispatch)(
    uploadApi.endpoints.generateAiMetadata.initiate({ fileIds: [file.id] })
  );

  promise
    .unwrap()
    .then((results) => {
      const result = results?.find((r) => r.id === file.id) ?? results?.[0];
      dispatch(
        setFileMetadataResult({
          index,
          uploadId,
          status: result ? METADATA_STATUS_BY_RESULT[result.status] : 'failed',
        })
      );
    })
    .catch(() => {
      dispatch(setFileMetadataResult({ index, uploadId, status: 'failed' }));
    });
};

/**
 * Uploads the given entry indices one at a time through the single-file endpoint.
 *
 * For each file: dispatches "uploading", wires `XHR.upload.onprogress` through a
 * per-frame batcher to `setFileProgress`, awaits the XHR, then dispatches
 * "complete" or "error". Each file is wrapped in its own try/catch so one failure
 * does not stop the batch. An abort stops the loop without starting further files.
 */
const runUploadPool = async ({
  entries,
  indices,
  token,
  uploadId,
  abortController,
  dispatch,
  concurrency = 1,
  generateAiMetadata,
}: {
  entries: UploadEntry[];
  indices: number[];
  token: string | null | undefined;
  uploadId: number;
  abortController: AbortController;
  dispatch: Dispatch;
  /** Parallel workers pulling from the queue. 1 (the default) = sequential. */
  concurrency?: number;
  generateAiMetadata: boolean;
}): Promise<UploadPoolResult> => {
  const url = `${window.strapi.backendURL}/upload/files`;
  const uploaded: UploadedFile[] = [];

  // Shared queue: each worker shifts the next index when it frees up, so N
  // files are in flight at any moment (not N-sized waves). With concurrency 1
  // this degenerates to the original strictly sequential loop.
  const queue = [...indices];

  const uploadOne = async (index: number) => {
    const entry = entries[index];
    if (!entry) {
      return;
    }

    const fileKey = getFileKey(uploadId, index);

    if (skippedFiles.delete(fileKey)) {
      return;
    }

    const fileName = entry.fileInfo?.name ?? entry.file.name;

    dispatch(setFileUploading({ name: fileName, index, size: entry.file.size, uploadId }));

    // Aborted by either a per-file cancel or the batch's own Cancel all.
    const fileAbortController = new AbortController();
    const abortFile = () => fileAbortController.abort();
    abortController.signal.addEventListener('abort', abortFile);
    fileAbortControllers.set(fileKey, fileAbortController);

    const formData = new FormData();
    formData.append('files', entry.file);
    formData.append('fileInfo', JSON.stringify(entry.fileInfo));

    // Coalesce high-frequency progress events into one dispatch per frame.
    const batcher = createRafBatcher<number>((bytes) => {
      dispatch(setFileProgress({ index, bytes, uploadId }));
    });

    try {
      if (entry.requestHeaders instanceof Error) {
        throw entry.requestHeaders;
      }

      const file = await uploadFileViaXHR(
        url,
        token,
        formData,
        fileAbortController.signal,
        (bytes) => batcher.schedule(bytes),
        entry.requestHeaders
      );
      batcher.cancel();
      uploaded.push(file);
      dispatch(
        setFileComplete({
          index,
          file: withTargetFolder(file, entry.fileInfo?.folder),
          uploadId,
          completedAt: Date.now(),
        })
      );
      entry.onUploaded?.(file);

      // Not awaited: overlaps with the next file's upload and can't fail the batch.
      maybeGenerateMetadata({
        file,
        index,
        uploadId,
        enabled: generateAiMetadata,
        dispatch,
      });
    } catch (err) {
      batcher.cancel();

      if (err instanceof UploadAbortedError) {
        // Batch or file was cancelled. Whoever cancelled marks the rows
        // (`cancelUpload` / `cancelFile`); a batch abort also stops the workers.
        return;
      }

      const message = err instanceof Error ? err.message : 'Upload failed';
      dispatch(
        setFileError({
          index,
          name: fileName,
          message,
          uploadId,
          tooLarge: getUploadTooLargeError(err),
        })
      );
    } finally {
      abortController.signal.removeEventListener('abort', abortFile);
      fileAbortControllers.delete(fileKey);
    }
  };

  // Guard non-finite/invalid values (NaN, Infinity, <1): `Math.floor(NaN)`
  // would propagate through Math.max to `Array.from({ length: NaN })` = zero
  // workers, silently uploading nothing. Anything invalid falls back to 1.
  const requested = Number.isFinite(concurrency) ? Math.floor(concurrency) : 1;
  const workerCount = Math.min(Math.max(1, requested), queue.length);

  const worker = async () => {
    while (queue.length > 0) {
      if (abortController.signal.aborted) {
        break;
      }

      const index = queue.shift();
      if (index === undefined) {
        break;
      }

      await uploadOne(index);
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  unregisterAbortController(uploadId);

  return { data: uploaded };
};

/**
 * Reuses the batch's AbortController so one Cancel stops both drops.
 * `runUploadPool` unregisters it on finish, hence the re-register below.
 *
 * Resolves with the whole batch's files, not just this leg's: the mutation
 * models one drop, and after a merge the drop is the batch. The earlier leg's
 * files come from the tail this run queued behind.
 */
const runMergedUploadPool = async ({
  entries,
  indices,
  token,
  uploadId,
  dispatch,
  concurrency,
  generateAiMetadata,
}: {
  entries: UploadEntry[];
  indices: number[];
  token: string | null | undefined;
  uploadId: number;
  dispatch: Dispatch;
  concurrency: number;
  generateAiMetadata: boolean;
}): Promise<UploadPoolResult> => {
  const abortController = abortControllers.get(uploadId) ?? new AbortController();

  const run = (poolTails.get(uploadId) ?? Promise.resolve(undefined)).then(
    (previous): UploadPoolResult | Promise<UploadPoolResult> => {
      // A failed earlier leg contributes no files; its error already reached the
      // store, and this leg still has files of its own to upload.
      const earlier = previous?.data ?? [];

      if (abortController.signal.aborted) {
        return { data: earlier, own: [] };
      }

      registerAbortController(uploadId, abortController);

      return runUploadPool({
        entries,
        indices,
        token,
        uploadId,
        abortController,
        dispatch,
        concurrency,
        generateAiMetadata,
      }).then((result) =>
        result.error
          ? result
          : { data: [...earlier, ...(result.data ?? [])], own: result.data ?? [] }
      );
    }
  );

  trackPoolRun(uploadId, run);

  // The chained value keeps every file in the batch, because the next merged leg
  // reads it as its own `earlier`. The caller gets only what it handed in: a
  // consumer that attached the result would otherwise re-attach the files the
  // earlier drop already added. (The Content Manager field attaches each file
  // through `onFileUploaded` instead.)
  return run.then((result) => (result.error ? result : { data: result.own ?? result.data }));
};

/* -------------------------------------------------------------------------------------------------
 * URL upload flow (SSE) — kept as-is for this iteration
 * -----------------------------------------------------------------------------------------------*/

/**
 * Parses a raw SSE text chunk into event/data pairs.
 *
 * SSE format:
 *   event: <eventName>\n
 *   data: <json>\n
 *   \n
 */
const parseSSEEvents = (chunk: string): Array<{ event: string; data: string }> => {
  const events: Array<{ event: string; data: string }> = [];
  const blocks = chunk.split('\n\n').filter(Boolean);

  for (const block of blocks) {
    let event = '';
    let data = '';

    for (const line of block.split('\n')) {
      if (line.startsWith('event: ')) {
        event = line.slice(7);
      } else if (line.startsWith('data: ')) {
        data = line.slice(6);
      }
    }

    if (event && data) {
      events.push({ event, data });
    }
  }

  return events;
};

/**
 * Makes a streaming upload-from-URLs request to the server.
 * Sends URLs as JSON body instead of FormData.
 */
const fetchUrlUploadStream = async ({
  token,
  urls,
  folderId,
  signal,
}: {
  token: string | null | undefined;
  urls: string[];
  folderId: number | null;
  signal: AbortSignal;
}): Promise<Response> => {
  const backendURL = window.strapi.backendURL;
  const headers = unstable_getRequestHeaders();
  headers.set('Content-Type', 'application/json');
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  return fetch(`${backendURL}/upload/actions/upload-from-urls`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ urls, folderId }),
    signal,
  });
};

/**
 * Processes an SSE stream from the URL upload endpoint.
 * Dispatches Redux actions for each file event and returns the final result.
 */
const processSSEStream = async ({
  response,
  dispatch,
  uploadId,
  generateAiMetadata,
  folderId,
}: {
  response: Response;
  dispatch: Dispatch;
  uploadId: number;
  generateAiMetadata: boolean;
  folderId?: number | null;
}): Promise<CreateFilesStream.Response | null> => {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let streamResult: CreateFilesStream.Response | null = null;
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    buffer += decoder.decode(value, { stream: true });

    // Process complete SSE events from the buffer
    const lastDoubleNewline = buffer.lastIndexOf('\n\n');
    if (lastDoubleNewline === -1) {
      // No complete events yet, keep buffering
      continue;
    }

    const completePart = buffer.slice(0, lastDoubleNewline + 2);
    buffer = buffer.slice(lastDoubleNewline + 2);

    const events = parseSSEEvents(completePart);

    for (const { event, data } of events) {
      const parsed = JSON.parse(data);
      const index = parsed.index as number;

      switch (event) {
        case 'file:fetching': {
          // URL is being fetched server-side - mark as uploading (processing)
          dispatch(setFileUploading({ name: parsed.url as string, index, size: 0, uploadId }));
          break;
        }
        case 'file:progress': {
          const payload = parsed as CreateFilesStreamEvents.FileProgressEvent;

          // No usable Content-Length on the remote: leave the row indeterminate
          if (payload.totalBytes === null) {
            break;
          }

          // Already throttled server-side (~5 frames a second per file), so no batching
          // here. `size` rides along because the row is still at 0 — see `setFileProgress`.
          dispatch(
            setFileProgress({
              index,
              bytes: payload.loadedBytes,
              size: payload.totalBytes,
              uploadId,
            })
          );
          break;
        }
        case 'file:uploading': {
          const payload = parsed as CreateFilesStreamEvents.FileUploadingEvent;
          dispatch(setFileUploading({ name: payload.name, index, size: payload.size, uploadId }));
          break;
        }
        case 'file:complete': {
          const payload = parsed as CreateFilesStreamEvents.FileCompleteEvent;
          dispatch(
            setFileComplete({
              index,
              file: withTargetFolder(payload.file, folderId),
              uploadId,
              completedAt: Date.now(),
            })
          );

          // Same fire-and-forget semantics as the file flow.
          maybeGenerateMetadata({
            file: payload.file,
            index,
            uploadId,
            enabled: generateAiMetadata,
            dispatch,
          });
          break;
        }
        case 'file:error': {
          const payload = parsed as CreateFilesStreamEvents.FileErrorEvent;
          dispatch(
            setFileError({
              index,
              name: payload.name,
              message: payload.message,
              uploadId,
              tooLarge: getUploadTooLargeError({ details: payload.details }),
            })
          );
          break;
        }
        case 'stream:complete': {
          const payload = parsed as CreateFilesStreamEvents.StreamCompleteEvent;
          streamResult = {
            data: payload.data,
            errors: payload.errors,
          };
          break;
        }
        default:
          console.error(`[SSE Upload] unknown event: ${event}`, parsed);
      }
    }
  }

  return streamResult;
};

const uploadApi = adminApi
  .enhanceEndpoints({
    addTagTypes: ['Asset', 'Folder', 'CountDocuments'],
  })
  .injectEndpoints({
    endpoints: (builder) => ({
      /**
       * Upload files to `/upload/files`, one request per file, through a worker
       * pool of `concurrency` parallel requests (default 1 = sequential). Real
       * per-file byte progress comes from `XHR.upload.onprogress`.
       */
      uploadFiles: builder.mutation<UploadedFile[], UploadFilesArgs>({
        queryFn: async (
          { formData, totalFiles, concurrency = 1, generateAiMetadata, onFileUploaded, owner },
          { dispatch, getState }
        ) => {
          const token = (getState() as RootState).admin_app?.token;

          // Extract the original files and their per-file fileInfo from the combined FormData.
          const files = formData.getAll('files') as File[];
          const fileInfoJson = formData.get('fileInfo') as string;
          const fileInfoArray = JSON.parse(fileInfoJson) as UploadFileInfo[];

          const requestHeaders = readRequestHeaders();
          const entries: UploadEntry[] = files.map((file, index) => ({
            file,
            fileInfo: fileInfoArray[index] ?? {
              name: file.name,
              caption: null,
              alternativeText: null,
              folder: null,
            },
            onUploaded: onFileUploaded,
            requestHeaders,
          }));

          const fileNames = entries.map((entry) => entry.fileInfo.name ?? entry.file.name);
          const fileSizes = entries.map((entry) => entry.file.size);

          // `uploadFromUrls` also leaves rows `pending`, but registers no batch —
          // so an unregistered batch is not ours to merge into, and appending would
          // land on top of its rows.
          const progress = (getState() as RootState).uploadProgress;
          const batch = getUploadEntries(progress.uploadId);
          const isMerge = batch !== undefined && isUploadInFlight(progress.files);

          if (isMerge) {
            const { uploadId } = progress;
            const offset = batch.entries.length;

            // No `totalFiles`: the reducer derives it from the rows it appends.
            dispatch(appendUploadFiles({ uploadId, fileNames, fileSizes, owner }));

            const mergedEntries = [...batch.entries, ...entries];

            // Merged files adopt the batch's flags: a new concurrency would raise
            // the ceiling it exists to impose.
            registerUploadEntries(
              uploadId,
              mergedEntries,
              batch.generateAiMetadata,
              batch.concurrency
            );

            return runMergedUploadPool({
              entries: mergedEntries,
              indices: entries.map((_, index) => offset + index),
              token,
              uploadId,
              dispatch,
              concurrency: batch.concurrency,
              generateAiMetadata: batch.generateAiMetadata,
            });
          }

          // Open the progress dialog
          dispatch(openUploadProgress({ totalFiles, fileNames, fileSizes, owner }));

          // Get the uploadId from state after dispatching
          const uploadId = (getState() as RootState).uploadProgress.uploadId;

          // Store original entries for retry functionality
          registerUploadEntries(uploadId, entries, generateAiMetadata, concurrency);

          // One AbortController per batch
          const abortController = new AbortController();
          registerAbortController(uploadId, abortController);

          const run = runUploadPool({
            entries,
            indices: entries.map((_, index) => index),
            token,
            uploadId,
            abortController,
            dispatch,
            concurrency,
            generateAiMetadata,
          });

          trackPoolRun(uploadId, run);

          return run;
        },
        // `Folder, LIST` refreshes the folder header count, which changes when
        // files are added to it.
        invalidatesTags: [
          { type: 'Asset', id: 'LIST' },
          { type: 'Folder', id: 'LIST' },
        ],
      }),

      /**
       * Upload a single, already-prepared file WITHOUT opening the global
       * upload-progress dialog. For flows that create one asset programmatically
       * (e.g. crop → "Save as copy"), where the bulk-upload progress UI is
       * inappropriate. Same endpoint as `uploadFiles`, minus the progress/retry
       * machinery.
       */
      uploadFileSilently: builder.mutation<UploadedFile, UploadEntry>({
        queryFn: async ({ file, fileInfo }, { getState }) => {
          const token = (getState() as RootState).admin_app?.token;
          const url = `${window.strapi.backendURL}/upload/files`;

          const formData = new FormData();
          formData.append('files', file);
          formData.append('fileInfo', JSON.stringify(fileInfo));

          try {
            const uploaded = await uploadFileViaXHR(
              url,
              token,
              formData,
              new AbortController().signal,
              () => {}
            );
            return { data: uploaded };
          } catch (err) {
            // Only pass on text the server actually sent. The XHR layer's own
            // fallbacks are hardcoded English, and callers here (crop → "Save
            // as copy") have a localized message of their own; an empty string
            // reads as "nothing usable" and lets theirs win.
            const message =
              err instanceof UploadFileError && err.isServerMessage ? err.message : '';
            return { error: { name: 'UnknownError', message } };
          }
        },
        // `Folder, LIST` refreshes the folder header count, which changes when
        // files are added to it.
        invalidatesTags: [
          { type: 'Asset', id: 'LIST' },
          { type: 'Folder', id: 'LIST' },
        ],
      }),

      /**
       * Retry uploading cancelled files.
       * Maps cancelled rows back to their original entries and re-runs only those
       * through the same upload pool with a fresh AbortController.
       */
      retryCancelledFiles: builder.mutation<UploadedFile[], void>({
        queryFn: async (_arg, { dispatch, getState }) => {
          const { uploadId, files: stateFiles } = (getState() as RootState).uploadProgress;
          const token = (getState() as RootState).admin_app?.token;

          const cancelledIndices = stateFiles
            .filter((f) => f.status === 'cancelled')
            .map((f) => f.index);

          if (cancelledIndices.length === 0) {
            return { error: { name: 'UnknownError', message: 'No cancelled files to retry' } };
          }

          const batch = getUploadEntries(uploadId);
          if (!batch) {
            return { error: { name: 'UnknownError', message: 'Original files not found' } };
          }

          // Reset cancelled files back to pending
          dispatch(retryCancelledFiles());
          rereadFailedRequestHeaders(
            batch.entries,
            cancelledIndices.map((index) => batch.entries[index])
          );

          // Fresh AbortController for the retry run
          const abortController = new AbortController();
          registerAbortController(uploadId, abortController);

          const run = runUploadPool({
            entries: batch.entries,
            indices: cancelledIndices,
            token,
            uploadId,
            abortController,
            dispatch,
            // Replay the retried rows with the flags the batch was started with.
            concurrency: batch.concurrency,
            generateAiMetadata: batch.generateAiMetadata,
          });

          // Retried rows are `pending` again, so a drop lands on the merge branch.
          // Untracked, that merge would find no tail to queue behind and run its
          // pool beside this one — two pools of `concurrency` each.
          trackPoolRun(uploadId, run);

          return run;
        },
        // `Folder, LIST` refreshes the folder header count, which changes when
        // files are added to it.
        invalidatesTags: [
          { type: 'Asset', id: 'LIST' },
          { type: 'Folder', id: 'LIST' },
        ],
      }),

      /**
       * Retry one cancelled or failed file of the current batch. Queued behind
       * whatever the batch still has in flight, so `concurrency` keeps holding.
       */
      retryUploadFile: builder.mutation<UploadedFile[], { uploadId: number; index: number }>({
        queryFn: async ({ uploadId, index }, { dispatch, getState }) => {
          const { uploadProgress, admin_app } = getState() as RootState;
          const batch = getUploadEntries(uploadId);

          if (uploadId !== uploadProgress.uploadId || !batch || !batch.entries[index]) {
            return { error: { name: 'UnknownError', message: 'Original file not found' } };
          }

          skippedFiles.delete(getFileKey(uploadId, index));
          dispatch(retryFile({ uploadId, index }));
          rereadFailedRequestHeaders(batch.entries, [batch.entries[index]]);

          return runMergedUploadPool({
            entries: batch.entries,
            indices: [index],
            token: admin_app?.token,
            uploadId,
            dispatch,
            concurrency: batch.concurrency,
            generateAiMetadata: batch.generateAiMetadata,
          });
        },
        invalidatesTags: [
          { type: 'Asset', id: 'LIST' },
          { type: 'Folder', id: 'LIST' },
        ],
      }),

      /**
       * Upload files from URLs.
       * Sends URLs to the server which fetches and uploads them (SSE flow, unchanged).
       */
      uploadFromUrls: builder.mutation<CreateFilesStream.Response, UploadFromUrlsArgs>({
        queryFn: async ({ urls, folderId, generateAiMetadata }, { dispatch, getState }) => {
          const token = (getState() as RootState).admin_app?.token;

          // Extract filenames from URLs for the progress dialog
          const fileNames = urls.map((url) => getFilenameFromUrl(url));

          // Open progress dialog with all URLs as pending files
          dispatch(
            openUploadProgress({
              totalFiles: urls.length,
              fileNames,
            })
          );

          // Get the uploadId from state after dispatching
          const uploadId = (getState() as RootState).uploadProgress.uploadId;

          // Create abort controller for this upload
          const abortController = new AbortController();
          registerAbortController(uploadId, abortController);

          try {
            // Send URLs to server for fetching and uploading
            const response = await fetchUrlUploadStream({
              token,
              urls,
              folderId,
              signal: abortController.signal,
            });

            if (!response.ok || !response.body) {
              unregisterAbortController(uploadId);

              let errorMessage = 'Upload request failed';
              try {
                const errorData = await response.json();
                if (errorData.error?.message) {
                  errorMessage = errorData.error.message;
                } else if (errorData.message) {
                  errorMessage = errorData.message;
                }
              } catch {
                errorMessage = `Upload failed with status ${response.status}`;
              }

              dispatch(setUploadFailed({ message: errorMessage }));

              return {
                error: {
                  name: 'UnknownError' as const,
                  message: errorMessage,
                  status: response.status,
                },
              };
            }

            // Process SSE stream from server
            const streamResult = await processSSEStream({
              response,
              dispatch,
              uploadId,
              generateAiMetadata,
              folderId,
            });

            unregisterAbortController(uploadId);

            if (streamResult && streamResult.data.length > 0) {
              return { data: streamResult };
            }

            return { data: { data: [], errors: [] } };
          } catch (err) {
            unregisterAbortController(uploadId);

            if (err instanceof DOMException && err.name === 'AbortError') {
              return { error: { name: 'UnknownError' as const, message: 'Upload cancelled' } };
            }

            const errorMessage = err instanceof Error ? err.message : 'Network error occurred';
            dispatch(setUploadFailed({ message: errorMessage }));

            return {
              error: {
                name: 'UnknownError' as const,
                message: errorMessage,
              },
            };
          }
        },
        // `Folder, LIST` refreshes the folder header count, which changes when
        // files are added to it.
        invalidatesTags: [
          { type: 'Asset', id: 'LIST' },
          { type: 'Folder', id: 'LIST' },
        ],
      }),

      /**
       * Generate AI metadata (alt text + caption) for the given assets.
       * Synchronous: resolves once every file has been processed and reports the
       * outcome per file, so non-images and individual failures don't fail the
       * whole batch. Existing alt text and captions are never overwritten.
       *
       * Lives here rather than in `assets.ts` because the upload flows dispatch it
       * directly via `initiate()` after each file completes, and `assets.ts` already
       * imports from this module — defining it there would be a circular import.
       * Re-exported from `assets.ts` for the components that consume the hook.
       */
      generateAiMetadata: builder.mutation<
        GenerateAIMetadata.Response['data'],
        { fileIds: number[] }
      >({
        query: ({ fileIds }) => ({
          url: '/upload/actions/generate-ai-metadata',
          method: 'POST',
          data: { fileIds },
        }),
        transformResponse: (response: { data: GenerateAIMetadata.Response['data'] }) =>
          response.data,
        invalidatesTags: (_result, _error, { fileIds }) => [
          ...fileIds.map((id) => ({ type: 'Asset' as const, id })),
          { type: 'Asset' as const, id: 'LIST' },
        ],
      }),
    }),
  });

export const {
  useUploadFilesMutation,
  useUploadFileSilentlyMutation,
  useRetryCancelledFilesMutation,
  useRetryUploadFileMutation,
  useUploadFromUrlsMutation,
  useGenerateAiMetadataMutation,
} = uploadApi;
export { uploadApi };
