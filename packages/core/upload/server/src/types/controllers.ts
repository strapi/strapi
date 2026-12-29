import type { Core } from '@strapi/types';

/**
 * Admin actions listing, reading and deleting files, listing the documents that use a file, counting
 * the documents that use a selection, and admin actions on AI metadata.
 */
export type AdminFileController = {
  find: Core.ControllerHandler;
  findOne: Core.ControllerHandler;
  findReferences: Core.ControllerHandler;
  findUsageCounts: Core.ControllerHandler;
  destroy: Core.ControllerHandler;
  getAIMetadataPendingCount: Core.ControllerHandler;
  createAIMetadataJob: Core.ControllerHandler;
  generateAIMetadata: Core.ControllerHandler;
  getLatestAIMetadataJob: Core.ControllerHandler;
};

/** Admin actions listing, reading, creating and updating folders, and reading the folder tree. */
export type AdminFolderController = {
  findOne: Core.ControllerHandler;
  find: Core.ControllerHandler;
  create: Core.ControllerHandler;
  update: Core.ControllerHandler;
  getStructure: Core.ControllerHandler;
};

/** Admin actions deleting and moving files and folders together. */
export type AdminFolderFileController = {
  deleteMany: Core.ControllerHandler;
  moveMany: Core.ControllerHandler;
};

/** Admin actions reading and updating the upload settings. */
export type AdminSettingsController = {
  updateSettings: Core.ControllerHandler;
  getSettings: Core.ControllerHandler;
};

/** Admin actions uploading and replacing files, and updating their information. */
export type AdminUploadController = {
  bulkUpdateFileInfo: Core.ControllerHandler;
  updateFileInfo: Core.ControllerHandler;
  replaceFile: Core.ControllerHandler;
  /**
   * Not routed: `upload` delegates to it when the request has files and no file ID.
   * @internal
   */
  uploadFiles: Core.ControllerHandler;
  uploadFile: Core.ControllerHandler;
  uploadFromUrls: Core.ControllerHandler;
  upload: Core.ControllerHandler;
};

/** Content API actions listing, reading, deleting and uploading files. */
export type ContentApiController = {
  find: Core.ControllerHandler;
  findPage: Core.ControllerHandler;
  findOne: Core.ControllerHandler;
  destroy: Core.ControllerHandler;
  /**
   * Not routed: `upload` delegates to it when the request has a file ID and no files.
   * @internal
   */
  updateFileInfo: Core.ControllerHandler;
  /**
   * Not routed: `upload` delegates to it when the request has files and a file ID.
   * @internal
   */
  replaceFile: Core.ControllerHandler;
  /**
   * Not routed: `upload` delegates to it when the request has files and no file ID.
   * @internal
   */
  uploadFiles: Core.ControllerHandler;
  upload: Core.ControllerHandler;
};

/** Content API actions listing and reading folders. */
export type ContentApiFolderController = {
  find: Core.ControllerHandler;
  findOne: Core.ControllerHandler;
};

/** Admin actions reading and updating the media library view configuration. */
export type ViewConfigurationController = {
  updateViewConfiguration: Core.ControllerHandler;
  findViewConfiguration: Core.ControllerHandler;
};

/** The controller contracts by name, as in the plugin's controllers map. Used to check the routes. */
export type Controllers = {
  'admin-file': AdminFileController;
  'admin-folder': AdminFolderController;
  'admin-folder-file': AdminFolderFileController;
  'admin-settings': AdminSettingsController;
  'admin-upload': AdminUploadController;
  'content-api': ContentApiController;
  folder: ContentApiFolderController;
  'view-configuration': ViewConfigurationController;
};

/** Default controller contracts loaded with the Upload server types. */
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Strapi {
    // eslint-disable-next-line @typescript-eslint/no-namespace
    namespace Registries {
      interface PackageControllers {
        'plugin::upload.admin-file': Controllers['admin-file'];
        'plugin::upload.admin-folder': Controllers['admin-folder'];
        'plugin::upload.admin-folder-file': Controllers['admin-folder-file'];
        'plugin::upload.admin-settings': Controllers['admin-settings'];
        'plugin::upload.admin-upload': Controllers['admin-upload'];
        'plugin::upload.content-api': Controllers['content-api'];
        'plugin::upload.folder': Controllers['folder'];
        'plugin::upload.view-configuration': Controllers['view-configuration'];
      }
    }
  }
}
