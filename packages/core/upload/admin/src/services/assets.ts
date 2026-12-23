import { encodeSearchQuery } from '../utils/searchQueryParam';

import { uploadApi } from './api';

import type {
  GetFiles,
  File,
  Pagination,
  UploadFileInfo,
  AssetWithPopulatedCreatedBy,
} from '../../../shared/contracts/files';

interface GetAssetsParams {
  page?: number;
  pageSize?: number;
  folder?: number | null;
  sort?: string;
  search?: string;
  /** Folder path a search is limited to, subfolders included. Ignored when not searching. */
  searchFolderPath?: string;
  /** Extra `filters[$and]` entries (list filters), AND-ed with the folder/search scope. */
  filters?: Record<string, unknown>[];
  /** Toolbar filter values, already encoded: `plugins[<pluginId>][<name>]` */
  plugins?: Record<string, Record<string, string>>;
}

interface GetAssetsResponse {
  results: File[];
  pagination: Pagination;
}

interface UpdateAssetArgs {
  id: number;
  fileInfo: Partial<UploadFileInfo>;
  /** The values of the plugin fields, by plugin id. Sent only when a plugin set one */
  plugins?: Record<string, unknown>;
}

interface ReplaceAssetArgs {
  id: number;
  // `File` is shadowed in this module by the asset-file contract type; the
  // global browser File is what we need for FormData.
  file: globalThis.File;
  fileInfo?: Partial<UploadFileInfo>;
}

const filtersByUsage = (params: GetAssetsParams | void) =>
  (params?.filters ?? []).some((clause) => 'isUsed' in clause);

const assetsApi = uploadApi.injectEndpoints({
  endpoints: (builder) => ({
    getAssets: builder.query<GetAssetsResponse, GetAssetsParams | void>({
      query: (params = {}) => {
        // `search` is destructured out so it never reaches the server as-is —
        // it is re-added below as the `_q` the API actually understands.
        const {
          folder,
          search,
          searchFolderPath,
          filters = [],
          ...rest
        } = params as GetAssetsParams;

        const queryParams: Record<string, unknown> = { ...rest };

        // List filters apply in BOTH modes: search composes with them (a
        // filtered search). While searching, the direct-children folder scope
        // gives way to the searched subtree, or to nothing for a global search.
        if (search) {
          queryParams['_q'] = encodeSearchQuery(search);

          const clauses = searchFolderPath
            ? [
                {
                  $or: [
                    { folderPath: searchFolderPath },
                    { folderPath: { $startsWith: `${searchFolderPath}/` } },
                  ],
                },
                ...filters,
              ]
            : filters;

          if (clauses.length > 0) {
            queryParams['filters'] = { $and: clauses };
          }
        } else {
          const folderScope =
            folder != null ? { folder: { id: folder } } : { folder: { id: { $null: true } } };

          queryParams['filters'] = {
            $and: [folderScope, ...filters],
          };
        }

        return {
          url: '/upload/files',
          method: 'GET',
          config: { params: queryParams },
        };
      },
      transformResponse: (response: GetFiles.Response['data']) => response,
      providesTags: (result, _error, params) => [
        ...(result?.results ?? []).map(({ id }) => ({ type: 'Asset' as const, id })),
        { type: 'Asset', id: 'LIST' },
        // Usage changes when a Content Manager entry is saved, which no `Asset`
        // tag hears about. Every document mutation of the Content Manager
        // invalidates `CountDocuments`, so an open usage-filtered list refetches
        // and a cached one is dropped.
        ...(filtersByUsage(params) ? ['CountDocuments' as const] : []),
      ],
    }),
    getAsset: builder.query<AssetWithPopulatedCreatedBy, number>({
      query: (id) => ({
        url: `/upload/files/${id}`,
        method: 'GET',
      }),
      providesTags: (_result, _error, id) => [{ type: 'Asset' as const, id }],
    }),
    /**
     * Update the editable metadata of an existing asset, through
     * `PUT /upload/files/<id>` (`admin-upload.updateFileInfo`).
     */
    updateAsset: builder.mutation<AssetWithPopulatedCreatedBy, UpdateAssetArgs>({
      query: ({ id, fileInfo, plugins }) => {
        const formData = new FormData();
        formData.append('fileInfo', JSON.stringify(fileInfo));

        if (plugins !== undefined) {
          formData.append('plugins', JSON.stringify(plugins));
        }

        return {
          url: `/upload/files/${id}`,
          method: 'PUT',
          data: formData,
        };
      },
      invalidatesTags: (_result, _error, { id }) => [
        { type: 'Asset' as const, id },
        { type: 'Asset' as const, id: 'LIST' },
        // The Location select routes a folder move through this mutation, which
        // changes both folders' counts — refresh the folder header count.
        { type: 'Folder' as const, id: 'LIST' },
      ],
    }),
    /**
     * Replace the binary content of an existing asset, through
     * `POST /upload/files/<id>/replace` (`admin-upload.replaceFile`) with a
     * multipart body. Uses the standard axios baseQuery (no streaming) since we
     * only ever replace one file at a time and don't need per-byte progress here.
     */
    replaceAsset: builder.mutation<AssetWithPopulatedCreatedBy, ReplaceAssetArgs>({
      query: ({ id, file, fileInfo }) => {
        const formData = new FormData();
        formData.append('files', file);
        if (fileInfo) {
          formData.append('fileInfo', JSON.stringify(fileInfo));
        }
        return {
          url: `/upload/files/${id}/replace`,
          method: 'POST',
          data: formData,
        };
      },
      invalidatesTags: (_result, _error, { id }) => [
        { type: 'Asset' as const, id },
        { type: 'Asset' as const, id: 'LIST' },
      ],
    }),
    /**
     * Permanently delete an asset by id. Hits the same endpoint as the legacy
     * `useRemoveAsset` hook so server behaviour is unchanged.
     */
    deleteAsset: builder.mutation<unknown, number>({
      query: (id) => ({
        url: `/upload/files/${id}`,
        method: 'DELETE',
      }),
      invalidatesTags: (_result, _error, id) => [
        { type: 'Asset' as const, id },
        { type: 'Asset' as const, id: 'LIST' },
        // Refresh the folder header count — deleting an asset changes it.
        { type: 'Folder' as const, id: 'LIST' },
      ],
    }),
    /**
     * Permanently delete several assets and/or folders in one request. Same
     * endpoint as the legacy bulk remove (`POST /upload/actions/bulk-delete`,
     * handled by `admin-folder-file.deleteMany`) so server behaviour is
     * unchanged — folder deletion cascades to everything inside.
     */
    bulkDeleteItems: builder.mutation<unknown, { fileIds: number[]; folderIds: number[] }>({
      query: ({ fileIds, folderIds }) => ({
        url: '/upload/actions/bulk-delete',
        method: 'POST',
        data: { fileIds, folderIds },
      }),
      invalidatesTags: [
        { type: 'Asset' as const, id: 'LIST' },
        { type: 'Folder' as const, id: 'LIST' },
        // The sidebar FolderTree reads /upload/folder-structure, which carries
        // its own tag — without it, deleted folders linger in the tree.
        { type: 'Folder' as const, id: 'STRUCTURE' },
      ],
    }),
  }),
});

export const {
  useGetAssetsQuery,
  useGetAssetQuery,
  useUpdateAssetMutation,
  useReplaceAssetMutation,
  useDeleteAssetMutation,
  useBulkDeleteItemsMutation,
} = assetsApi;

/**
 * `generateAiMetadata` is defined in `./api` (the upload flows dispatch it directly
 * after each file completes, and this module imports from there) — re-exported here
 * so asset components keep a single import site for asset-related hooks.
 */
export { useGenerateAiMetadataMutation } from './api';
