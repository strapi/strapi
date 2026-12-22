import os from 'os';
import path from 'path';
import fse from 'fs-extra';
import _ from 'lodash';
import { errors, async } from '@strapi/utils';

import type { Context } from 'koa';

import { getService } from '../utils';
import { ACTIONS, FILE_MODEL_UID } from '../constants';
import {
  validateBulkUpdateBody,
  validateUploadBody,
  validateUploadFileBody,
} from './validation/admin/upload';
import { findEntityAndCheckPermissions } from './utils/find-entity-and-check-permissions';
import { isIntegerId } from '../utils/integer-id';
import { Config, FileInfo } from '../types';
import { prepareUploadRequest, type FileUploadError } from '../utils/mime-validation';
import type { UploadFileInfo } from '../../../shared/contracts/files';
import type { UrlFetchProgress } from '../services/file';

/**
 * Minimum delay between two `file:progress` frames for the same URL.
 *
 * `fetchUrlToInputFile` reports once per streamed chunk (~8000 calls for a 512MB file at
 * 64KB chunks); at ~5 frames a second a 10s transfer costs ~50 frames, which is plenty for
 * a bar the user watches.
 */
const URL_FETCH_PROGRESS_INTERVAL_MS = 200;

/**
 * Parses `fileInfo` when it comes as a JSON string, as the validation would, so the plugin steps
 * get the same values for every body. In a multipart body, `plugins` is a JSON string too. A string
 * that does not parse stays as sent, for the validation to refuse.
 */
const parseJsonFields = (body: unknown, isMultipart: boolean) => {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return body;
  }

  const parsed: Record<string, unknown> = { ...body };

  for (const key of isMultipart ? ['fileInfo', 'plugins'] : ['fileInfo']) {
    if (typeof parsed[key] === 'string') {
      try {
        parsed[key] = JSON.parse(parsed[key] as string);
      } catch {
        // Left as sent
      }
    }
  }

  return parsed;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * A `fileInfo` without `folder` keeps the file in its folder. Set that folder, so the plugin steps
 * always see where the file is saved.
 */
const withCurrentFolder = (body: unknown, file: { folder?: { id: number } | null }) => {
  if (!isRecord(body) || !isRecord(body.fileInfo) || body.fileInfo.folder !== undefined) {
    return body;
  }

  return { ...body, fileInfo: { ...body.fileInfo, folder: file.folder?.id ?? null } };
};

export default {
  async bulkUpdateFileInfo(ctx: Context) {
    const {
      state: { userAbility, user },
      request: { body },
    } = ctx;

    const { updates } = await validateBulkUpdateBody(body);
    const uploadService = getService('upload');

    const results = await async.map(
      updates,
      async ({ id, fileInfo }: { id: number; fileInfo: FileInfo }) => {
        const { pm } = await findEntityAndCheckPermissions(
          userAbility,
          ACTIONS.update,
          FILE_MODEL_UID,
          id
        );

        const updated = await uploadService.updateFileInfo(id, fileInfo as any, { user });

        // Sign file urls for private providers
        const signedFile = await getService('file').signFileUrls(updated);

        return pm.sanitizeOutput(signedFile, { action: ACTIONS.read });
      }
    );

    ctx.body = results;
  },

  /**
   * `PUT /upload/files/:id`
   *
   * Update the editable metadata (`fileInfo`) of an existing file. Also reached
   * through the `POST /upload` multiplexer, which delegates here with the id in
   * `ctx.query` — hence the dual read below, route params winning.
   */
  async updateFileInfo(ctx: Context) {
    const {
      state: { userAbility, user },
      request: { body },
    } = ctx;

    const id = ctx.params?.id ?? ctx.query.id;

    if (typeof id !== 'string') {
      throw new errors.ValidationError('File id is required');
    }

    // Postgres refuses a query on an id that is not an integer
    if (!isIntegerId(id)) {
      throw new errors.NotFoundError();
    }

    const uploadService = getService('upload');
    // Before the plugin steps, which get the file's id
    const { pm, file: storedFile } = await findEntityAndCheckPermissions(
      userAbility,
      ACTIONS.update,
      FILE_MODEL_UID,
      id
    );

    const { data: preparedBody, save } = await strapi
      .service('admin::form-extensions')
      .internal_prepare('upload-file', {
        body: withCurrentFolder(parseJsonFields(body, Boolean(ctx.is('multipart'))), storedFile),
        user,
        ability: userAbility,
        entityId: Number(id),
      });

    const data = await validateUploadBody(preparedBody);

    const file = await save(() => uploadService.updateFileInfo(id, data.fileInfo as any, { user }));

    // Sign file urls for private providers
    const signedFile = await getService('file').signFileUrls(file);

    ctx.body = await pm.sanitizeOutput(signedFile, { action: ACTIONS.read });
  },

  /**
   * `POST /upload/files/:id/replace`
   *
   * Replace the binary content of an existing file. Also reached through the
   * `POST /upload` multiplexer, which delegates here with the id in `ctx.query`
   * — hence the dual read below, route params winning.
   */
  async replaceFile(ctx: Context) {
    const {
      state: { userAbility, user },
      request: { body, files: { files: filesInput } = {} },
    } = ctx;

    const id = ctx.params?.id ?? ctx.query.id;

    if (typeof id !== 'string') {
      throw new errors.ValidationError('File id is required');
    }

    const uploadService = getService('upload');
    const { pm } = await findEntityAndCheckPermissions(
      userAbility,
      ACTIONS.update,
      FILE_MODEL_UID,
      id
    );

    if (Array.isArray(filesInput) && filesInput.length > 1) {
      throw new errors.ApplicationError('Cannot replace a file with multiple ones');
    }

    const files = Array.isArray(filesInput) ? filesInput[0] : filesInput;

    const {
      validFiles,
      filteredBody,
      errors: validationErrors,
    } = await prepareUploadRequest(files, body, strapi);
    if (validFiles.length === 0) {
      throw new errors.ValidationError(validationErrors[0].message);
    }

    const data = (await validateUploadBody(filteredBody)) as { fileInfo: FileInfo };
    const replacedFile = await uploadService.replace(id, { data, file: validFiles[0] }, { user });

    // Regenerate AI metadata for image replacements so the alt text / caption
    // reflect the new file content. Mirrors the post-upload hook in
    // `uploadFiles`; failure is logged and swallowed to keep the replace flow
    // resilient when the AI provider is unavailable.
    const aiMetadataService = getService('aiMetadata');
    if (replacedFile?.mime?.startsWith('image/') && (await aiMetadataService.isEnabled())) {
      try {
        const metadataResults = await aiMetadataService.processFiles([replacedFile]);
        await aiMetadataService.updateFilesWithAIMetadata([replacedFile], metadataResults, user);
      } catch (error) {
        strapi.log.warn('AI metadata generation failed on replace, proceeding without it', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // Sign file urls for private providers
    const signedFile = await getService('file').signFileUrls(replacedFile);

    ctx.body = await pm.sanitizeOutput(signedFile, { action: ACTIONS.read });
  },

  async uploadFiles(ctx: Context) {
    const {
      state: { userAbility, user },
      request: { body, files: { files } = {} },
    } = ctx;

    const uploadService = getService('upload');
    const pm = strapi.service('admin::permission').createPermissionsManager({
      ability: userAbility,
      action: ACTIONS.create,
      model: FILE_MODEL_UID,
    });

    if (!pm.isAllowed) {
      return ctx.forbidden();
    }

    const {
      validFiles,
      filteredBody,
      errors: validationErrors,
    } = await prepareUploadRequest(files, body, strapi);
    if (validFiles.length === 0) {
      throw new errors.ValidationError(validationErrors[0].message);
    }

    const isMultipleFiles = validFiles.length > 1;
    const data = await validateUploadBody(filteredBody, isMultipleFiles);

    let filesArray = validFiles;

    if (
      data.fileInfo &&
      Array.isArray(data.fileInfo) &&
      filesArray.length === data.fileInfo.length
    ) {
      // Reorder filesArray to match data.fileInfo order
      const alignedFilesArray = data.fileInfo
        .map((info) => {
          return filesArray.find((file) => file.originalFilename === info.name);
        })
        .filter(Boolean) as any[];

      filesArray = alignedFilesArray;
    }

    // Upload files first to get thumbnails
    const uploadedFiles = await uploadService.upload({ data, files: filesArray }, { user });
    if (uploadedFiles.some((file) => file.mime?.startsWith('image/'))) {
      await getService('metrics').trackUsage('didUploadImage');
    }

    const aiMetadataService = getService('aiMetadata');

    // AFTER upload - generate AI metadata for images
    if (await aiMetadataService.isEnabled()) {
      try {
        const metadataResults = await aiMetadataService.processFiles(uploadedFiles);
        // Update the uploaded files with AI metadata
        await aiMetadataService.updateFilesWithAIMetadata(uploadedFiles, metadataResults, user);
      } catch (error) {
        strapi.log.warn('AI metadata generation failed, proceeding without AI enhancements', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // Sign file urls for private providers
    const signedFiles = await async.map(uploadedFiles, getService('file').signFileUrls);

    ctx.body = await pm.sanitizeOutput(signedFiles, { action: ACTIONS.read });
    ctx.status = 201;
  },

  /**
   * `POST /upload/files`
   *
   * Upload a single file and return the created File.
   *
   * Accepts one file per request (multipart `files` + `fileInfo`) and returns a
   * single `File` object. Unlike `uploadFiles`, it does **not** run AI metadata
   * generation inline — that responsibility is decoupled and will be handled by a
   * background job. Auth and permission checks mirror `POST /upload`.
   */
  async uploadFile(ctx: Context) {
    const {
      state: { userAbility, user },
      request: { body, files: { files } = {} },
    } = ctx;

    const uploadService = getService('upload');
    const pm = strapi.service('admin::permission').createPermissionsManager({
      ability: userAbility,
      action: ACTIONS.create,
      model: FILE_MODEL_UID,
    });

    if (!pm.isAllowed) {
      return ctx.forbidden();
    }

    if (_.isEmpty(files) || (!Array.isArray(files) && files.size === 0)) {
      throw new errors.ApplicationError('Files are empty');
    }

    // Accept a single file per request; ignore any extras defensively.
    const file = Array.isArray(files) ? files[0] : files;
    const fileName = file.originalFilename || 'unknown';

    // Parse the single fileInfo object from the multipart body.
    let fileInfo: UploadFileInfo = {
      name: fileName,
      caption: null,
      alternativeText: null,
      folder: null,
    };
    if (body?.fileInfo) {
      const raw = body.fileInfo;
      if (typeof raw === 'string') {
        fileInfo = JSON.parse(raw);
      } else if (Array.isArray(raw)) {
        fileInfo = (typeof raw[0] === 'string' ? JSON.parse(raw[0]) : raw[0]) as UploadFileInfo;
      } else {
        fileInfo = raw as UploadFileInfo;
      }
    }

    // Validate this single file using security checks.
    const { validFiles, errors: validationErrors } = await prepareUploadRequest(
      file,
      { fileInfo: JSON.stringify(fileInfo) },
      strapi
    );

    if (validFiles.length === 0) {
      throw new errors.ValidationError(validationErrors[0]?.message || 'Validation failed');
    }

    const data = await validateUploadFileBody({ fileInfo });

    // Plugins may give the copy the original's settings, so the user must be able to read it
    const copyOf = data.fileInfo?.copyOf;
    if (copyOf != null) {
      await findEntityAndCheckPermissions(userAbility, ACTIONS.read, FILE_MODEL_UID, copyOf);
    }

    const [uploadedFile] = await uploadService.upload({ data, files: [validFiles[0]] }, { user });

    if (uploadedFile.mime?.startsWith('image/')) {
      await getService('metrics').trackUsage('didUploadImage');
    }

    // No inline AI metadata generation — intentionally decoupled for the async job.

    // Sign file url for private providers.
    const signedFile = await getService('file').signFileUrls(uploadedFile);

    ctx.body = await pm.sanitizeOutput(signedFile, { action: ACTIONS.read });
    ctx.status = 201;
  },

  /**
   * `POST /upload/actions/upload-from-urls`
   *
   * Upload files from URLs with SSE streaming for per-file progress
   *
   * Accepts JSON body with URLs and fetches them server-side.
   * Streams Server-Sent Events as each URL is fetched and uploaded:
   * - file:fetching  — when starting to fetch a URL
   * - file:progress  — throttled byte progress of the remote → server temp file transfer
   * - file:uploading — when upload starts for a fetched file
   * - file:complete  — when a file is successfully uploaded
   * - file:error     — when a URL fetch or upload fails
   * - stream:complete — final summary with all results
   */
  async uploadFromUrls(ctx: Context) {
    const {
      state: { userAbility, user },
      request: { body },
    } = ctx;

    const uploadService = getService('upload');
    const fileService = getService('file');
    const pm = strapi.service('admin::permission').createPermissionsManager({
      ability: userAbility,
      action: ACTIONS.create,
      model: FILE_MODEL_UID,
    });

    if (!pm.isAllowed) {
      return ctx.forbidden();
    }

    // Parse and validate request body
    const { urls, folderId } = body as { urls?: string[]; folderId?: number | null };

    if (!urls || !Array.isArray(urls) || urls.length === 0) {
      throw new errors.ApplicationError('URLs are required');
    }

    if (urls.length > 20) {
      throw new errors.ApplicationError('Maximum 20 URLs allowed per request');
    }

    // Take manual control of the response for SSE streaming
    ctx.respond = false;
    const res = ctx.res;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });

    const writeSSE = (event: string, data: Record<string, unknown>) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const total = urls.length;
    const uploadErrors: FileUploadError[] = [];
    const successfulFiles: any[] = [];

    // Create temp directory for fetched files
    const tmpWorkingDirectory = await fse.mkdtemp(path.join(os.tmpdir(), 'strapi-url-upload-'));
    const { sizeLimit } = strapi.config.get<Config>('plugin::upload');

    try {
      // Process each URL sequentially
      for (let i = 0; i < urls.length; i += 1) {
        const url = urls[i];

        writeSSE('file:fetching', { url, index: i, total });

        try {
          // `fetchUrlToInputFile` reports raw, unthrottled progress — coalescing it into a
          // sane frame rate is the caller's job. State is per URL: the loop is sequential.
          let lastProgressAt = 0;
          let hasAnnouncedSize = false;
          let hasReachedTotal = false;

          const onFetchProgress = ({ bytesWritten, totalBytes }: UrlFetchProgress) => {
            // The frame that reaches the total always goes out, or a throttled last chunk
            // leaves the row short of 100% until `file:complete`.
            const isFinal = !hasReachedTotal && totalBytes !== null && bytesWritten >= totalBytes;
            if (
              hasAnnouncedSize &&
              !isFinal &&
              Date.now() - lastProgressAt < URL_FETCH_PROGRESS_INTERVAL_MS
            ) {
              return;
            }

            hasAnnouncedSize = true;
            hasReachedTotal = hasReachedTotal || isFinal;
            lastProgressAt = Date.now();

            writeSSE('file:progress', {
              index: i,
              loadedBytes: bytesWritten,
              totalBytes,
              phase: 'fetch',
            });
          };

          // Fetch URL to temp file
          const { file } = await fileService.fetchUrlToInputFile(
            url,
            tmpWorkingDirectory,
            sizeLimit,
            onFetchProgress
          );
          const fileName = file.originalFilename;

          writeSSE('file:uploading', {
            name: fileName,
            index: i,
            total,
            size: file.size,
          });

          // Validate using security checks
          const fileInfo: UploadFileInfo = {
            name: fileName,
            caption: null,
            alternativeText: null,
            folder: folderId ?? null,
          };

          const { validFiles, errors: validationErrors } = await prepareUploadRequest(
            file,
            { fileInfo: JSON.stringify(fileInfo) },
            strapi
          );

          if (validFiles.length === 0) {
            const errorMessage = validationErrors[0]?.message || 'Validation failed';
            uploadErrors.push({ name: fileName, message: errorMessage });
            writeSSE('file:error', { name: fileName, url, index: i, message: errorMessage });
          } else {
            // Upload the file
            const data = await validateUploadBody({ fileInfo }, false);
            const [uploadedFile] = await uploadService.upload(
              { data, files: [validFiles[0]] },
              { user }
            );

            // Sign file url
            const signedFile = await fileService.signFileUrls(uploadedFile);
            successfulFiles.push(signedFile);

            writeSSE('file:complete', { name: fileName, index: i, file: signedFile });
          }
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          uploadErrors.push({ name: url, message: errorMessage });
          writeSSE('file:error', {
            url,
            index: i,
            message: errorMessage,
            ...(error instanceof errors.ApplicationError && { details: error.details }),
          });
        }
      }

      // Track image upload metric once if any images were uploaded
      if (successfulFiles.some((file) => file.mime?.startsWith('image/'))) {
        await getService('metrics').trackUsage('didUploadImage');
      }

      // Send final stream summary
      writeSSE('stream:complete', {
        data: await pm.sanitizeOutput(successfulFiles, { action: ACTIONS.read }),
        errors: uploadErrors,
      });
    } finally {
      // Clean up temp directory
      await fse.remove(tmpWorkingDirectory);
    }

    res.end();
  },

  // TODO: split into multiple endpoints
  async upload(ctx: Context) {
    const {
      query: { id },
      request: { files: { files } = {} },
    } = ctx;

    if (_.isEmpty(files) || (!Array.isArray(files) && files.size === 0)) {
      if (id) {
        return this.updateFileInfo(ctx);
      }

      throw new errors.ApplicationError('Files are empty');
    }

    await (id ? this.replaceFile : this.uploadFiles)(ctx);
  },
};
