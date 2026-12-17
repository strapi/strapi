import { pipeline } from 'stream';
import fs, { ReadStream } from 'fs';
import path from 'path';
import fse from 'fs-extra';
import * as utils from '@strapi/utils';

// Also loads global.strapi, without having to put @strapi/types in the regular dependencies
import type { Providers } from '@strapi/types';

interface File {
  name: string;
  alternativeText?: string;
  caption?: string;
  width?: number;
  height?: number;
  formats?: Record<string, unknown>;
  hash: string;
  ext?: string;
  mime: string;
  size: number;
  sizeInBytes: number;
  url: string;
  previewUrl?: string;
  path?: string;
  provider?: string;
  provider_metadata?: Record<string, unknown>;
  stream?: ReadStream;
  buffer?: Buffer;
}

const { PayloadTooLargeError } = utils.errors;
const { kbytesToBytes, bytesToHumanReadable } = utils.file;

const UPLOADS_FOLDER_NAME = 'uploads';

// Opening or syncing a folder fails with one of these on Windows, on some network filesystems, and
// when the process can write to the folder but not read it
const FOLDER_SYNC_SKIPPED_CODES = [
  'EACCES',
  'EISDIR',
  'EINVAL',
  'ENOSYS',
  'ENOTSUP',
  'EOPNOTSUPP',
  'EPERM',
];

/**
 * Makes a new file's folder entry survive a power loss: syncing the file only covers its content.
 * When the folder can't be synced the upload still succeeds, with a warning the first time.
 */
const createFolderSync = (folderPath: string) => {
  // Windows never supports it, so there is nothing to act on there
  let shouldWarn = process.platform !== 'win32';

  return async (): Promise<void> => {
    try {
      const folder = await fs.promises.open(folderPath, 'r');
      try {
        await folder.sync();
      } finally {
        await folder.close();
      }
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (!code || !FOLDER_SYNC_SKIPPED_CODES.includes(code)) {
        throw error;
      }

      if (shouldWarn) {
        shouldWarn = false;
        strapi.log.warn(
          `The upload folder (${folderPath}) can't be synced to disk (${code}). Files uploaded just before a power loss may be missing. Make sure Strapi can read the folder and that its filesystem supports syncing folders.`
        );
      }
    }
  };
};

interface InitOptions {
  sizeLimit?: number;
}

interface CheckFileSizeOptions {
  sizeLimit?: number;
}

const providerModule = {
  init({ sizeLimit: providerOptionsSizeLimit }: InitOptions = {}) {
    // TODO V5: remove providerOptions sizeLimit
    if (providerOptionsSizeLimit) {
      process.emitWarning(
        '[deprecated] In future versions, "sizeLimit" argument will be ignored from upload.config.providerOptions. Move it to upload.config'
      );
    }

    // Ensure uploads folder exists
    const uploadPath = path.resolve(strapi.dirs.static.public, UPLOADS_FOLDER_NAME);
    if (!fse.pathExistsSync(uploadPath)) {
      throw new Error(
        `The upload folder (${uploadPath}) doesn't exist or is not accessible. Please make sure it exists.`
      );
    }

    const syncUploadFolder = createFolderSync(uploadPath);

    return {
      checkFileSize(file: File, options: CheckFileSizeOptions) {
        const { sizeLimit } = options ?? {};

        // TODO V5: remove providerOptions sizeLimit
        if (providerOptionsSizeLimit) {
          if (kbytesToBytes(file.size) > providerOptionsSizeLimit)
            throw new PayloadTooLargeError(
              `${file.name} exceeds size limit of ${bytesToHumanReadable(
                providerOptionsSizeLimit
              )}.`,
              {
                code: 'SizeLimitExceeded',
                limit: providerOptionsSizeLimit,
                setting: 'upload.config.providerOptions.sizeLimit',
              }
            );
        } else if (sizeLimit) {
          if (kbytesToBytes(file.size) > sizeLimit)
            throw new PayloadTooLargeError(
              `${file.name} exceeds size limit of ${bytesToHumanReadable(sizeLimit)}.`,
              { code: 'SizeLimitExceeded', limit: sizeLimit }
            );
        }
      },
      uploadStream(file: File): Promise<void> {
        if (!file.stream) {
          return Promise.reject(new Error('Missing file stream'));
        }

        const { stream } = file;

        return new Promise((resolve, reject) => {
          pipeline(
            stream,
            fs.createWriteStream(path.join(uploadPath, `${file.hash}${file.ext}`), { flush: true }),
            (err) => {
              if (err) {
                return reject(err);
              }

              syncUploadFolder().then(() => {
                file.url = `/${UPLOADS_FOLDER_NAME}/${file.hash}${file.ext}`;

                resolve();
              }, reject);
            }
          );
        });
      },
      upload(file: File): Promise<void> {
        if (!file.buffer) {
          return Promise.reject(new Error('Missing file buffer'));
        }

        const { buffer } = file;

        return new Promise((resolve, reject) => {
          // write file in public/assets folder
          fs.writeFile(
            path.join(uploadPath, `${file.hash}${file.ext}`),
            buffer,
            { flush: true },
            (err) => {
              if (err) {
                return reject(err);
              }

              syncUploadFolder().then(() => {
                file.url = `/${UPLOADS_FOLDER_NAME}/${file.hash}${file.ext}`;

                resolve();
              }, reject);
            }
          );
        });
      },
      replaceStream(newFile: File, oldFile: File): Promise<void> {
        if (!newFile.stream) {
          return Promise.reject(new Error('Missing file stream'));
        }

        // If the destination path is unchanged, writing the new file overwrites
        // the old one atomically. If the hash or extension changed, write the
        // new file first then unlink the old one so we never leave a gap.
        const newPath = path.join(uploadPath, `${newFile.hash}${newFile.ext}`);
        const oldPath = path.join(uploadPath, `${oldFile.hash}${oldFile.ext}`);
        const samePath = newPath === oldPath;

        const { stream } = newFile;

        return new Promise((resolve, reject) => {
          pipeline(stream, fs.createWriteStream(newPath, { flush: true }), (err) => {
            if (err) {
              return reject(err);
            }

            syncUploadFolder().then(() => {
              newFile.url = `/${UPLOADS_FOLDER_NAME}/${newFile.hash}${newFile.ext}`;

              if (!samePath && fs.existsSync(oldPath)) {
                fs.unlink(oldPath, (unlinkErr) => {
                  if (unlinkErr) {
                    return reject(unlinkErr);
                  }
                  resolve();
                });
                return;
              }

              resolve();
            }, reject);
          });
        });
      },
      replace(newFile: File, oldFile: File): Promise<void> {
        if (!newFile.buffer) {
          return Promise.reject(new Error('Missing file buffer'));
        }

        const newPath = path.join(uploadPath, `${newFile.hash}${newFile.ext}`);
        const oldPath = path.join(uploadPath, `${oldFile.hash}${oldFile.ext}`);
        const samePath = newPath === oldPath;

        const { buffer } = newFile;

        return new Promise((resolve, reject) => {
          fs.writeFile(newPath, buffer, { flush: true }, (err) => {
            if (err) {
              return reject(err);
            }

            syncUploadFolder().then(() => {
              newFile.url = `/${UPLOADS_FOLDER_NAME}/${newFile.hash}${newFile.ext}`;

              if (!samePath && fs.existsSync(oldPath)) {
                fs.unlink(oldPath, (unlinkErr) => {
                  if (unlinkErr) {
                    return reject(unlinkErr);
                  }
                  resolve();
                });
                return;
              }

              resolve();
            }, reject);
          });
        });
      },
      delete(file: File): Promise<string | void> {
        return new Promise((resolve, reject) => {
          const filePath = path.join(uploadPath, `${file.hash}${file.ext}`);

          if (!fs.existsSync(filePath)) {
            resolve("File doesn't exist");
            return;
          }

          // remove file from public/assets folder
          fs.unlink(filePath, (err) => {
            if (err) {
              return reject(err);
            }

            resolve();
          });
        });
      },
    };
  },
};

// Checked apart from its declaration, so the contract does not re-type the parameters the
// provider leaves to inference.
providerModule satisfies Providers.Upload.Factory<InitOptions>;

export default providerModule;
