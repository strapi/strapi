import os from 'os';
import path from 'path';
import fs from 'fs';
import fse from 'fs-extra';
import _ from 'lodash';
import { extension } from 'mime-types';
import {
  async,
  sanitize,
  contentTypes as contentTypesUtils,
  errors,
  emitAudit,
  file as fileUtils,
} from '@strapi/utils';

import type { Core, Data, UID } from '@strapi/types';

import { FILE_MODEL_UID, FOLDER_MODEL_UID, ALLOWED_WEBHOOK_EVENTS } from '../constants';
import { getService } from '../utils';
import {
  describeMediaTypes,
  isMediaTypeAllowed,
  type AllowedMediaType,
} from '../utils/media-types';
import { findAndCountRestPage } from '../utils/rest-pagination';
import { AUDITED_EVENTS, getUploadSettingsChanges, toAuditedFile } from '../audit-logs';

import type { Config, File, InputFile, UploadableFile, FileInfo } from '../types';
import type { ViewConfiguration } from '../controllers/validation/admin/configureView';
import type { Settings } from '../controllers/validation/admin/settings';

type User = {
  id: string | number;
};

type ID = string | number;

type CommonOptions = {
  user?: User;
};

type Metas = {
  refId?: ID;
  ref?: string;
  field?: string;
  path?: string;
  tmpWorkingDirectory?: string;
};

const { UPDATED_BY_ATTRIBUTE, CREATED_BY_ATTRIBUTE } = contentTypesUtils.constants;
const { MEDIA_CREATE, MEDIA_UPDATE, MEDIA_DELETE } = ALLOWED_WEBHOOK_EVENTS;

// The audit log records the folder of an updated file
const FOLDER_REF_POPULATE = { folder: { fields: ['id', 'name'] } };

const { ApplicationError, NotFoundError, ValidationError } = errors;
const { bytesToKbytes } = fileUtils;

/**
 * Queue a provider operation for a later `Promise.all`, with a rejection handler
 * attached in the same turn so a fast failure is never an unhandled rejection.
 *
 * `Promise.resolve` first — a provider may hand back a plain value, which
 * `Promise.all` accepts but `.catch` would throw on.
 */
const queueConcurrentOperation = <T>(queue: Promise<T>[], operation: Promise<T>) => {
  Promise.resolve(operation).catch(() => undefined);
  queue.push(operation);
};

const normalizeMime = (mime: string) => mime.split(';')[0].trim().toLowerCase();

/**
 * `formatFileInfo` builds `.false` for a file with no extension and a MIME type that has
 * none either. A replace keeps the old extension rather than move the file there.
 */
const isUsableExtension = (ext?: string | null) => Boolean(ext) && ext !== '.false';

/**
 * Browsers decode a raster image from its bytes, so a JPEG served under a `.png` url
 * still shows. SVG is markup, so it never shares an extension with a raster image.
 */
const isRasterImage = (mime: string) => mime.startsWith('image/') && mime !== 'image/svg+xml';

/**
 * Whether a replacement can keep the old extension, and so the old url: the same MIME
 * type, two MIME types that map to the same extension, or two raster images. A file
 * stored without a MIME type keeps its extension, as before.
 */
const canKeepExtension = (oldMime?: string | null, newMime?: string | null) => {
  if (!oldMime || !newMime) {
    return true;
  }

  const oldType = normalizeMime(oldMime);
  const newType = normalizeMime(newMime);

  if (oldType === newType || (isRasterImage(oldType) && isRasterImage(newType))) {
    return true;
  }

  const oldExtension = extension(oldType);

  return oldExtension !== false && oldExtension === extension(newType);
};

/**
 * An all-digit value is a numeric id; anything else is a documentId. A documentId can
 * start with a digit (e.g. `'3d52c864df72fcc68ab62ebe'`), so `parseInt` must not be used.
 */
const isNumericId = (id: Data.ID | Data.DocumentID) => /^\d+$/.test(String(id));

/**
 * Files can be addressed by numeric id or documentId (1:1, files have no draft & publish).
 * A numeric id passes through untouched; a documentId resolves to the file's numeric id,
 * or `undefined` when no file has it.
 */
export const resolveFileId = async (strapi: Core.Strapi, id: Data.ID | Data.DocumentID) => {
  if (isNumericId(id)) {
    return id;
  }

  const file = await strapi.db
    .query(FILE_MODEL_UID)
    .findOne({ where: { documentId: id }, select: ['id'] });

  return file?.id;
};

export default ({ strapi }: { strapi: Core.Strapi }) => {
  const fileService = getService('file');

  const sendMediaMetrics = async (data: Pick<File, 'caption' | 'alternativeText'>) => {
    if (_.has(data, 'caption') && !_.isEmpty(data.caption)) {
      await getService('metrics').trackUsage('didSaveMediaWithCaption');
    }

    if (_.has(data, 'alternativeText') && !_.isEmpty(data.alternativeText)) {
      await getService('metrics').trackUsage('didSaveMediaWithAlternativeText');
    }
  };

  const createAndAssignTmpWorkingDirectoryToFiles = async (
    files: InputFile | InputFile[]
  ): Promise<string> => {
    const tmpWorkingDirectory = await fse.mkdtemp(path.join(os.tmpdir(), 'strapi-upload-'));

    if (Array.isArray(files)) {
      files.forEach((file) => {
        file.tmpWorkingDirectory = tmpWorkingDirectory;
      });
    } else {
      files.tmpWorkingDirectory = tmpWorkingDirectory;
    }

    return tmpWorkingDirectory;
  };

  function filenameReservedRegex() {
    // eslint-disable-next-line no-control-regex
    return /[<>:"/\\|?*\u0000-\u001F]/g;
  }

  function windowsReservedNameRegex() {
    return /^(con|prn|aux|nul|com\d|lpt\d)$/i;
  }

  /**
   * Copied from https://github.com/sindresorhus/valid-filename package
   */
  function isValidFilename(string: string) {
    if (!string || string.length > 255) {
      return false;
    }
    if (filenameReservedRegex().test(string) || windowsReservedNameRegex().test(string)) {
      return false;
    }
    if (string === '.' || string === '..') {
      return false;
    }
    return true;
  }

  async function emitEvent(event: string, data: Record<string, any>) {
    const modelDef = strapi.getModel(FILE_MODEL_UID);
    const sanitizedData = await sanitize.sanitizers.defaultSanitizeOutput(
      {
        schema: modelDef,
        getModel(uid: string) {
          return strapi.getModel(uid as UID.Schema);
        },
      },
      data
    );

    strapi.eventHub.emit(event, { media: sanitizedData });
  }

  /**
   * `refId` is either the numeric id of one entry row or an entry's documentId. A documentId
   * maps to every row of `ref` that carries it — draft and published, every locale — the
   * way the document service links a non-draft-and-publish source to a draft-and-publish
   * target. Resolved before the file is persisted so an unknown documentId orphans nothing.
   * `ref` is user input: it is only looked up when it names a registered model.
   * A documentId is only accepted for content types; components need the numeric id.
   */
  async function resolveRefIds(ref: UID.Schema, refId: Data.ID | Data.DocumentID): Promise<ID[]> {
    if (isNumericId(refId)) {
      return [refId];
    }

    const model = strapi.getModel(ref);

    if (!model) {
      return [refId];
    }

    if (model.modelType !== 'contentType') {
      throw new ValidationError('refId must be a numeric id when ref is not a content type');
    }

    const entries = await strapi.db
      .query(ref)
      .findMany({ where: { documentId: refId }, select: ['id'] });

    if (entries.length === 0) {
      throw new NotFoundError(`No ${ref} entry found with documentId "${refId}"`);
    }

    return entries.map((entry) => entry.id);
  }

  async function formatFileInfo(
    { filename, type, size }: { filename: string; type: string; size: number },
    fileInfo: Partial<FileInfo> = {},
    metas: {
      refId?: ID;
      ref?: string;
      field?: string;
      path?: string;
      tmpWorkingDirectory?: string;
    } = {}
  ): Promise<Omit<UploadableFile, 'getStream'>> {
    const fileService = getService('file');
    const imageManipulationService = getService('image-manipulation');

    if (!isValidFilename(filename)) {
      throw new ApplicationError('File name contains invalid characters');
    }

    let ext = path.extname(filename);
    if (!ext) {
      ext = `.${extension(type)}`;
    }
    const usedName = (fileInfo.name || filename).normalize();
    const basename = path.basename(usedName, ext);

    // Prevent null characters in file name
    if (!isValidFilename(filename)) {
      throw new ApplicationError('File name contains invalid characters');
    }

    const entity: Omit<UploadableFile, 'getStream'> = {
      name: usedName,
      alternativeText: fileInfo.alternativeText,
      caption: fileInfo.caption,
      focalPoint: fileInfo.focalPoint,
      folder: fileInfo.folder,
      folderPath: await fileService.getFolderPath(fileInfo.folder),
      hash: imageManipulationService.generateFileName(basename),
      ext,
      mime: type,
      size: bytesToKbytes(size),
      sizeInBytes: size,
    };

    const { refId, ref, field } = metas;

    if (refId && ref && field) {
      const ids = await resolveRefIds(ref as UID.Schema, refId);

      entity.related = ids.map((id) => ({
        id,
        __type: ref,
        __pivot: { field },
      }));
    }

    if (metas.path) {
      entity.path = metas.path;
    }

    if (metas.tmpWorkingDirectory) {
      entity.tmpWorkingDirectory = metas.tmpWorkingDirectory;
    }

    return entity;
  }

  async function enhanceAndValidateFile(
    file: InputFile,
    fileInfo: FileInfo,
    metas?: Metas
  ): Promise<UploadableFile> {
    // Prefer detected MIME type from security validation. Treat application/octet-stream as
    // undeclared so we use detected type when the client sends no real Content-Type.
    const detected = (file as any).detectedMimeType;
    const declared = file.mimetype || '';
    const mimeType =
      detected ||
      (declared && declared !== 'application/octet-stream' ? declared : undefined) ||
      'application/octet-stream';

    const currentFile = (await formatFileInfo(
      {
        filename: file.originalFilename ?? 'unamed',
        type: mimeType,
        size: file.size,
      },
      fileInfo,
      {
        ...metas,
        tmpWorkingDirectory: file.tmpWorkingDirectory,
      }
    )) as UploadableFile;

    currentFile.filepath = file.filepath;
    currentFile.getStream = () => fs.createReadStream(file.filepath);

    const { optimize, isImage, isFaultyImage, isOptimizableImage } = strapi
      .plugin('upload')
      .service('image-manipulation');

    if (await isImage(currentFile)) {
      if (await isFaultyImage(currentFile)) {
        throw new ApplicationError('File is not a valid image');
      }
      if (await isOptimizableImage(currentFile)) {
        return optimize(currentFile);
      }
    }

    return currentFile;
  }

  async function upload(
    {
      data,
      files,
    }: {
      data: Record<string, unknown>;
      files: InputFile[];
    },
    opts?: CommonOptions
  ) {
    const { user } = opts ?? {};
    // create temporary folder to store files for stream manipulation
    const tmpWorkingDirectory = await createAndAssignTmpWorkingDirectoryToFiles(files);

    const uploadedFiles: File[] = [];
    try {
      const { fileInfo, ...metas } = data;

      const fileArray = Array.isArray(files) ? files : [files];
      const fileInfoArray = Array.isArray(fileInfo) ? fileInfo : [fileInfo];

      const doUpload = async (file: InputFile, fileInfo: FileInfo) => {
        const fileData = await enhanceAndValidateFile(file, fileInfo, metas);
        return uploadFileAndPersist(fileData, { user });
      };

      const concurrentUploadSize = Math.max(
        1,
        strapi.config.get<Config>('plugin::upload').concurrentUploadSize ?? 1
      );

      const fileBatches = _.chunk(
        fileArray.map((file, idx) => ({ file, fileInfo: fileInfoArray[idx] || {} })),
        concurrentUploadSize
      );

      for (const batch of fileBatches) {
        // allSettled: every sibling finishes before we decide anything
        const results = await Promise.allSettled(
          batch.map(({ file, fileInfo }) => doUpload(file, fileInfo))
        );

        // Keep every file that persisted, even when a sibling in this batch failed
        for (const result of results) {
          if (result.status === 'fulfilled') {
            uploadedFiles.push(result.value);
          }
        }

        // Rethrow the first failure in input order; no later batch starts
        const failure = results.find(
          (result): result is PromiseRejectedResult => result.status === 'rejected'
        );
        if (failure) {
          throw failure.reason;
        }
      }
    } catch (error) {
      try {
        await rollbackUploadedFiles(uploadedFiles);
      } catch (rollbackError) {
        // A failure while setting up the rollback must not replace the original error
        strapi.log.error('Failed to roll back uploaded files', { error: rollbackError });
      }
      throw error;
    } finally {
      // delete temporary folder
      await fse.remove(tmpWorkingDirectory);
    }

    return uploadedFiles;
  }

  // `_.set(fileData, ['formats', key], ...)` reads an all-digit key (a `breakpoints`
  // entry like `{ 100: 100 }`) as an array index and builds an array when formats is
  // unset, so build the object explicitly.
  function setFormat(fileData: UploadableFile, key: string, format: UploadableFile) {
    fileData.formats = { ...fileData.formats, [key]: format };
  }

  /**
   * When uploading an image, an additional thumbnail is generated.
   * Also, if there are responsive formats defined, another set of images will be generated too.
   *
   * @param {*} fileData
   */
  async function uploadImage(fileData: UploadableFile) {
    const { getDimensions, generateThumbnail, generateResponsiveFormats, isResizableImage } =
      getService('image-manipulation');

    // Store width and height of the original image
    const { width, height } = await getDimensions(fileData);

    // Make sure this is assigned before calling any upload
    // That way it can mutate the width and height
    _.assign(fileData, {
      width,
      height,
    });

    // For performance reasons, all uploads are wrapped in a single Promise.all
    const uploadThumbnail = async (thumbnailFile: UploadableFile) => {
      await getService('provider').upload(thumbnailFile);
      setFormat(fileData, 'thumbnail', thumbnailFile);
    };

    // Generate thumbnail and responsive formats
    const uploadResponsiveFormat = async (format: { key: string; file: UploadableFile }) => {
      const { key, file } = format;
      await getService('provider').upload(file);
      setFormat(fileData, key, file);
    };

    const uploadPromises: Promise<void>[] = [];

    // Upload image
    queueConcurrentOperation(uploadPromises, getService('provider').upload(fileData));

    // Generate & Upload thumbnail and responsive formats
    if (await isResizableImage(fileData)) {
      const thumbnailFile = await generateThumbnail(fileData);
      if (thumbnailFile) {
        queueConcurrentOperation(uploadPromises, uploadThumbnail(thumbnailFile));
      }

      const formats = await generateResponsiveFormats(fileData);
      if (Array.isArray(formats) && formats.length > 0) {
        for (const format of formats) {
          if (!format) continue;
          queueConcurrentOperation(uploadPromises, uploadResponsiveFormat(format));
        }
      }
    }
    // Wait for all uploads to finish
    await Promise.all(uploadPromises);
  }

  /**
   * Like uploadImage, but pairs the main file and each format with its old
   * counterpart and routes through provider.replace so providers that implement
   * an atomic replace can use it. Formats that no longer exist on the new image
   * are deleted; formats that didn't exist on the old image are uploaded fresh.
   */
  async function replaceImage(fileData: UploadableFile, oldFile: File) {
    const { getDimensions, generateThumbnail, generateResponsiveFormats, isResizableImage } =
      getService('image-manipulation');

    const { width, height } = await getDimensions(fileData);

    _.assign(fileData, {
      width,
      height,
    });

    const replaceFormat = async (key: string, newFormat: UploadableFile) => {
      const oldFormat = oldFile.formats?.[key] as File | undefined;
      if (oldFormat) {
        await getService('provider').replace(newFormat, oldFormat);
      } else {
        await getService('provider').upload(newFormat);
      }
      setFormat(fileData, key, newFormat);
    };

    const promises: Promise<unknown>[] = [];

    // Replace the main file
    queueConcurrentOperation(promises, getService('provider').replace(fileData, oldFile));

    const newFormatKeys = new Set<string>();

    if (await isResizableImage(fileData)) {
      const thumbnailFile = await generateThumbnail(fileData);
      if (thumbnailFile) {
        newFormatKeys.add('thumbnail');
        queueConcurrentOperation(promises, replaceFormat('thumbnail', thumbnailFile));
      }

      const formats = await generateResponsiveFormats(fileData);
      if (Array.isArray(formats) && formats.length > 0) {
        for (const format of formats) {
          if (!format) continue;
          newFormatKeys.add(format.key);
          queueConcurrentOperation(promises, replaceFormat(format.key, format.file));
        }
      }
    }

    // Delete any formats that existed on the old file but are not present on the new one
    if (
      oldFile.formats &&
      oldFile.provider === strapi.config.get<Config>('plugin::upload').provider
    ) {
      for (const oldKey of Object.keys(oldFile.formats)) {
        if (!newFormatKeys.has(oldKey)) {
          const oldFormat = oldFile.formats[oldKey] as File;
          queueConcurrentOperation(promises, strapi.plugin('upload').provider.delete(oldFormat));
        }
      }
    }

    await Promise.all(promises);
  }

  /**
   * Upload a file. If it is an image it will generate a thumbnail
   * and responsive formats (if enabled).
   */
  async function uploadFileAndPersist(fileData: UploadableFile, opts?: CommonOptions) {
    const { user } = opts ?? {};

    const config = strapi.config.get<Config>('plugin::upload');
    const { isImage } = getService('image-manipulation');

    await getService('provider').checkFileSize(fileData);

    if (await isImage(fileData)) {
      await uploadImage(fileData);
    } else {
      await getService('provider').upload(fileData);
    }

    _.set(fileData, 'provider', config.provider);

    // Persist file(s)
    return add(fileData, { user });
  }

  async function updateFileInfo(
    id: ID,
    { name, alternativeText, caption, focalPoint, folder }: FileInfo,
    opts?: CommonOptions
  ) {
    const { user } = opts ?? {};

    const dbFile = await findOne(id, FOLDER_REF_POPULATE);

    if (!dbFile) {
      throw new NotFoundError();
    }

    const fileService = getService('file');

    const newName = _.isNil(name) ? dbFile.name : name;
    const newInfos = {
      name: newName,
      alternativeText: _.isNil(alternativeText) ? dbFile.alternativeText : alternativeText,
      caption: _.isNil(caption) ? dbFile.caption : caption,
      focalPoint: _.isNil(focalPoint) ? dbFile.focalPoint : focalPoint,
      ...(_.isUndefined(folder) ? {} : { folder }),
      folderPath: _.isUndefined(folder)
        ? dbFile.folderPath
        : await fileService.getFolderPath(folder),
    };

    return update(id, newInfos, { user }, { previous: dbFile });
  }

  /**
   * The media fields using `file` that accept its current type but would not accept
   * `mime`, each named "<display name> (<field>)" with its `allowedTypes`. A field that
   * already holds a file it doesn't accept (set through the API, for instance) is left
   * out: a replace doesn't make it worse, so it shouldn't be blocked by it.
   */
  async function findFieldsRejectingMime(file: File, mime: string | undefined) {
    // @ts-expect-error - no dynamic types
    const { joinTable } = strapi.db.metadata.get(FILE_MODEL_UID).attributes.related;
    const typeColumn = joinTable.morphColumn.typeColumn.name;

    const usages: Array<Record<string, string>> = await strapi.db
      .queryBuilder(joinTable.name)
      .select([typeColumn, 'field'])
      .where({ [joinTable.joinColumn.name]: file.id })
      .execute();

    const rejecting = new Map<string, { field: string; allowedTypes: AllowedMediaType[] }>();

    for (const usage of usages) {
      const uid = usage[typeColumn];
      const fieldName = usage.field;
      const model = strapi.getModel(uid as UID.Schema);
      const attribute = model?.attributes?.[fieldName];

      if (attribute?.type !== 'media') {
        continue;
      }

      const allowedTypes = (attribute.allowedTypes ?? []) as AllowedMediaType[];

      if (isMediaTypeAllowed(allowedTypes, file.mime) && !isMediaTypeAllowed(allowedTypes, mime)) {
        rejecting.set(`${uid}.${fieldName}`, {
          field: `${model.info?.displayName ?? uid} (${fieldName})`,
          allowedTypes,
        });
      }
    }

    return [...rejecting.values()];
  }

  async function replace(
    id: ID,
    { data, file }: { data: { fileInfo: FileInfo } & Metas; file: InputFile },
    opts?: CommonOptions
  ) {
    const { user } = opts ?? {};

    const config = strapi.config.get<Config>('plugin::upload');

    const { isImage } = getService('image-manipulation');

    const dbFile = await findOne(id, FOLDER_REF_POPULATE);
    if (!dbFile) {
      throw new NotFoundError();
    }

    // create temporary folder to store files for stream manipulation
    const tmpWorkingDirectory = await createAndAssignTmpWorkingDirectoryToFiles(file);

    let fileData: UploadableFile;

    try {
      // `refId` / `ref` / `field` are dropped rather than forwarded: `formatFileInfo` turns
      // them into a one-element `related` array, and a bare array reaches the morph join as
      // `set` — which deletes every row for this file, detaching it from every other entry
      // that uses it. Attaching an existing file to an entry is the content API's job.
      const { fileInfo, refId: _refId, ref: _ref, field: _field, ...metas } = data;
      fileData = await enhanceAndValidateFile(file, fileInfo, metas);

      // Replacing a file writes new bytes just like creating one, so it has to
      // respect sizeLimit too. Checked before any provider write, and measured on
      // the same post-optimization file as the create path (uploadFileAndPersist).
      await getService('provider').checkFileSize(fileData);

      // A field's `allowedTypes` is only checked when a file is picked for it. Without
      // this, replacing the file could put a PDF in an images-only field of every entry
      // that uses it. Checked before any provider write.
      const rejectingFields = await findFieldsRejectingMime(dbFile, fileData.mime);

      if (rejectingFields.length > 0) {
        throw new ApplicationError(
          rejectingFields
            .map(
              ({ field, allowedTypes }) =>
                `${field} only accepts ${describeMediaTypes(allowedTypes)}.`
            )
            .join(' '),
          { fields: rejectingFields }
        );
      }

      // Keep a constant hash so the file url doesn't change when the file is replaced.
      // The old extension is kept only while the url can still serve the new file:
      // a PDF stored under the old `.png` url is served as an image and shows as broken.
      _.assign(fileData, {
        hash: dbFile.hash,
        ext:
          canKeepExtension(dbFile.mime, fileData.mime) || !isUsableExtension(fileData.ext)
            ? dbFile.ext
            : fileData.ext,
      });

      // A plain replace sends no folder, so `formatFileInfo` resolved folderPath to
      // '/' while the relation survived — and folder deletion selects by folderPath,
      // which orphaned the file. An explicitly sent folder still moves it.
      if (fileInfo?.folder === undefined) {
        _.assign(fileData, { folderPath: dbFile.folderPath });
      }

      // `update` only writes the keys it gets, so clear the old image values. A new
      // image gets its own from replaceImage / uploadImage; a non-image keeps null,
      // like a fresh upload of the same file.
      _.assign(fileData, { width: null, height: null, formats: null });

      const replacesWithImage = await isImage(fileData);

      if (dbFile.provider === config.provider) {
        if (replacesWithImage) {
          await replaceImage(fileData, dbFile);
        } else {
          // The new file is not an image, so it has no formats. Replace the main
          // file, then delete any formats the old image left behind — otherwise
          // they're orphaned in storage since the DB record no longer tracks them.
          await getService('provider').replace(fileData, dbFile);
          if (dbFile.formats) {
            await Promise.all(
              Object.keys(dbFile.formats).map((key) =>
                strapi.plugin('upload').provider.delete(dbFile.formats![key] as File)
              )
            );
          }
        }
      } else if (replacesWithImage) {
        // Cross-provider replacement: no delete on the old provider, upload to the new one.
        await uploadImage(fileData);
      } else {
        await getService('provider').upload(fileData);
      }

      _.set(fileData, 'provider', config.provider);
    } finally {
      // delete temporary folder
      await fse.remove(tmpWorkingDirectory);
    }

    return update(id, fileData, { user }, { replaced: true, previous: dbFile });
  }

  type FolderRef = { id: number; name: string } | null;

  async function getFolderAfterUpdate(
    values: Partial<UploadableFile>,
    previous: { folder?: FolderRef } | null
  ): Promise<FolderRef> {
    const previousFolder = previous?.folder ?? null;

    if (values.folder === undefined) {
      return previousFolder;
    }

    const value = values.folder as number | { id: number } | null;
    const folderId = value !== null && typeof value === 'object' ? value.id : value;

    if (folderId == null) {
      return null;
    }

    if (previousFolder && Number(previousFolder.id) === Number(folderId)) {
      return previousFolder;
    }

    return strapi.db
      .query(FOLDER_MODEL_UID)
      .findOne({ where: { id: folderId }, select: ['id', 'name'] });
  }

  async function update(
    id: ID,
    values: Partial<UploadableFile>,
    opts?: CommonOptions,
    {
      replaced = false,
      previous: knownPrevious,
    }: { replaced?: boolean; previous?: Record<string, any> } = {}
  ) {
    const { user } = opts ?? {};

    const fileValues = { ...values };
    if (user) {
      Object.assign(fileValues, {
        [UPDATED_BY_ATTRIBUTE]: user.id,
      });
    }

    await sendMediaMetrics(fileValues);

    // Callers that already read the file pass it, with its folder
    const previous =
      knownPrevious ??
      (await strapi.db
        .query(FILE_MODEL_UID)
        .findOne({ where: { id }, populate: { folder: { select: ['id', 'name'] } } }));

    const res = await strapi.db.query(FILE_MODEL_UID).update({ where: { id }, data: fileValues });

    await emitEvent(MEDIA_UPDATE, res);

    // The webhook event above carries no folder (a private field) and not the file as it was
    if (res && previous) {
      const folder = await getFolderAfterUpdate(values, previous);
      strapi.eventHub.emit(AUDITED_EVENTS.MEDIA_UPDATE_AUDIT, {
        file: toAuditedFile({ ...res, folder }),
        previous: toAuditedFile(previous),
        replaced,
      });
    }

    return res;
  }

  async function add(values: any, opts?: CommonOptions) {
    const { user } = opts ?? {};

    const fileValues = { ...values };
    if (user) {
      Object.assign(fileValues, {
        [UPDATED_BY_ATTRIBUTE]: user.id,
        [CREATED_BY_ATTRIBUTE]: user.id,
      });
    }

    await sendMediaMetrics(fileValues);

    const res = await strapi.db.query(FILE_MODEL_UID).create({ data: fileValues });

    await emitEvent(MEDIA_CREATE, res);

    return res;
  }

  async function findOne(id: ID, populate = {}) {
    const query = strapi.get('query-params').transform(FILE_MODEL_UID, {
      populate,
    });

    const file = await strapi.db.query(FILE_MODEL_UID).findOne({
      where: { id },
      ...query,
    });

    if (!file) return file;

    // Sign file URLs if using private provider
    return fileService.signFileUrls(file);
  }

  async function findMany(query: any = {}): Promise<File[]> {
    const files = await strapi.db
      .query(FILE_MODEL_UID)
      .findMany(strapi.get('query-params').transform(FILE_MODEL_UID, query));

    // Sign file URLs if using private provider
    return async.map(files, (file: File) => fileService.signFileUrls(file));
  }

  async function findPage(query: any = {}) {
    const result = await strapi.db
      .query(FILE_MODEL_UID)
      .findPage(strapi.get('query-params').transform(FILE_MODEL_UID, query));

    // Sign file URLs if using private provider
    const signedResults = await async.map(result.results, (file: File) =>
      fileService.signFileUrls(file)
    );

    return {
      ...result,
      results: signedResults,
    };
  }

  /**
   * REST-aware paginated find for the content API files endpoint, with signed URLs.
   */
  async function findAndCountPage(query: any = {}) {
    const { results, pagination } = await findAndCountRestPage(strapi, FILE_MODEL_UID, query);

    const signedResults = await async.map(results, (file: File) => fileService.signFileUrls(file));

    return { results: signedResults, pagination };
  }

  /**
   * Best-effort rollback of files persisted by a failed upload request. Each file is
   * removed with `remove()` (provider + DB). Removals run in chunks of `concurrentUploadSize`,
   * the same bound `upload()` uses. Failures are logged, never thrown, so the caller always
   * sees the original upload error.
   */
  async function rollbackUploadedFiles(files: File[]) {
    const concurrentUploadSize = Math.max(
      1,
      strapi.config.get<Config>('plugin::upload').concurrentUploadSize ?? 1
    );

    for (const chunk of _.chunk(files, concurrentUploadSize)) {
      const results = await Promise.allSettled(chunk.map((file) => remove(file)));

      results.forEach((result, idx) => {
        if (result.status === 'rejected') {
          strapi.log.error(`Failed to roll back uploaded file ${chunk[idx].id}`, {
            error: result.reason,
          });
        }
      });
    }
  }

  async function remove(file: File) {
    const config = strapi.config.get<Config>('plugin::upload');

    // execute delete function of the provider
    if (file.provider === config.provider) {
      await strapi.plugin('upload').provider.delete(file);

      if (file.formats) {
        const keys = Object.keys(file.formats);

        await Promise.all(
          keys.map((key) => {
            return strapi.plugin('upload').provider.delete(file.formats![key]);
          })
        );
      }
    }

    const media = await strapi.db.query(FILE_MODEL_UID).findOne({
      where: { id: file.id },
    });

    await emitEvent(MEDIA_DELETE, media);

    return strapi.db.query(FILE_MODEL_UID).delete({ where: { id: file.id } });
  }

  async function getSettings() {
    const res = await strapi.store!({ type: 'plugin', name: 'upload', key: 'settings' }).get({});

    return res as Settings | null;
  }

  async function setSettings(value: Settings) {
    if (value.responsiveDimensions === true) {
      await getService('metrics').trackUsage('didEnableResponsiveDimensions');
    } else {
      await getService('metrics').trackUsage('didDisableResponsiveDimensions');
    }

    const previous = await getSettings();

    await strapi.store!({ type: 'plugin', name: 'upload', key: 'settings' }).set({ value });

    const changes = getUploadSettingsChanges(previous, value);

    if (Object.keys(changes).length > 0) {
      await emitAudit({ strapi }, AUDITED_EVENTS.UPLOAD_SETTINGS_UPDATE, { changes });
    }
  }

  async function getConfiguration() {
    const res = await strapi.store!({
      type: 'plugin',
      name: 'upload',
      key: 'view_configuration',
    }).get({});

    return res as ViewConfiguration | null;
  }

  function setConfiguration(value: ViewConfiguration) {
    return strapi.store!({ type: 'plugin', name: 'upload', key: 'view_configuration' }).set({
      value,
    });
  }

  return {
    formatFileInfo,
    upload,
    updateFileInfo,
    replace,
    findOne,
    findMany,
    findPage,
    findAndCountPage,
    remove,
    getSettings,
    setSettings,
    getConfiguration,
    setConfiguration,

    /**
     * exposed for testing only
     * @internal
     */
    _uploadImage: uploadImage,
    _replaceImage: replaceImage,
    _queueConcurrentOperation: queueConcurrentOperation,
  };
};
