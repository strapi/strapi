import type { Data } from '@strapi/types';

import type { FileUsageCount, GetFilesUsageCount } from '../../../../shared/contracts/files';
import type { ReferencingVersion } from './build-references-page';

type SelectedFile = {
  id: Data.ID;
  name: string;
  /** `null` for the root files uploaded before folders existed (v4.3) */
  folderPath: string | null;
};

type SelectedFolder = {
  id: Data.ID;
  path: string;
  /** The number of files inside, subfolders included */
  assets: number;
  /** The files inside that may be used: those that no document uses are left out */
  files: { id: Data.ID; name: string }[];
};

type BuildUsageCountsOptions = {
  /** The selected files, in the order of the request */
  files: SelectedFile[];
  /** The selected folders, in the order of the request */
  folders: SelectedFolder[];
};

/** Whether a folder path is the given folder or one of its subfolders; `null` is the root */
const isInFolder = (folderPath: string | null, path: string) =>
  folderPath !== null && (folderPath === path || folderPath.startsWith(`${path}/`));

/**
 * Counts the documents that use the selected files and folders, from the versions referencing
 * them. Versions of a document (draft, published, locales) count once, keyed like
 * `buildReferencesPage` does, and a file or a document selected several times (directly and
 * through a folder, or through a folder and its subfolder) counts once in `meta.counts`.
 */
const buildUsageCounts = (
  versions: ReferencingVersion[],
  { files, folders }: BuildUsageCountsOptions
): Omit<GetFilesUsageCount.Response, 'error'> => {
  // file id -> the documents using it
  const documentsByFile = new Map<string, Set<string>>();
  const publishedDocuments = new Set<string>();
  const requiredDocuments = new Set<string>();

  for (const version of versions) {
    const documentKey = `${version.contentTypeUid}:${version.documentId}`;

    for (const fileId of version.fileIds) {
      const documents = documentsByFile.get(String(fileId)) ?? new Set<string>();
      documents.add(documentKey);
      documentsByFile.set(String(fileId), documents);
    }

    if (version.isPublished) publishedDocuments.add(documentKey);
    if (version.requiredField) requiredDocuments.add(documentKey);
  }

  const documentsOf = (fileId: Data.ID) => documentsByFile.get(String(fileId)) ?? new Set<string>();

  const toUsageCount = ({ id, name }: { id: Data.ID; name: string }): FileUsageCount => ({
    id,
    name,
    documents: documentsOf(id).size,
  });

  const usedFileIds = new Set<string>();
  const allDocuments = new Set<string>();

  const markUsed = (fileId: Data.ID) => {
    const documents = documentsOf(fileId);

    if (documents.size === 0) return;

    usedFileIds.add(String(fileId));
    documents.forEach((document) => allDocuments.add(document));
  };

  files.forEach((file) => markUsed(file.id));

  const folderItems = folders.map((folder) => {
    const usedFiles = folder.files.map(toUsageCount).filter((file) => file.documents > 0);
    const folderDocuments = new Set(usedFiles.flatMap((file) => [...documentsOf(file.id)]));

    usedFiles.forEach((file) => markUsed(file.id));

    return { id: folder.id, assets: folder.assets, documents: folderDocuments.size, usedFiles };
  });

  // A folder inside another selected folder, and a file inside a selected folder, are already
  // counted by that folder
  const outerFolders = folders.filter(
    (folder) => !folders.some((other) => other !== folder && isInFolder(folder.path, other.path))
  );
  const filesOutsideFolders = files.filter(
    (file) => !outerFolders.some((folder) => isInFolder(file.folderPath, folder.path))
  );
  const assets =
    filesOutsideFolders.length + outerFolders.reduce((sum, folder) => sum + folder.assets, 0);

  return {
    data: { files: files.map(toUsageCount), folders: folderItems },
    meta: {
      counts: {
        assets,
        usedAssets: usedFileIds.size,
        total: allDocuments.size,
        published: publishedDocuments.size,
        requiredField: requiredDocuments.size,
      },
    },
  };
};

export type { BuildUsageCountsOptions };
export { buildUsageCounts };
