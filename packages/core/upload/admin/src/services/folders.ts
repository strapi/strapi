import { encodeSearchQuery } from '../utils/searchQueryParam';

import { uploadApi } from './api';

import type {
  Folder,
  FolderNode,
  CreateFolders,
  GetFolder,
  GetFolders,
  GetFolderStructure,
  BulkMoveFolders,
  UpdateFolder,
} from '../../../shared/contracts/folders';

export type FolderWithCounts = Omit<Folder, 'children' | 'files'> & {
  children?: { count: number };
  files?: { count: number };
};

interface GetFoldersParams {
  parentId?: number | null;
  /** Comma-separated rules, e.g. `updatedAt:DESC,name:ASC`. Defaults to alphabetical. */
  sort?: string;
  search?: string;
  /** Folder path a search is limited to, subfolders included. Ignored when not searching. */
  searchFolderPath?: string;
  /** Extra `filters[$and]` entries (list filters), AND-ed with the parent/search scope. */
  filters?: Record<string, unknown>[];
  /** Toolbar filter values, already encoded: `plugins[<pluginId>][<name>]` */
  plugins?: Record<string, Record<string, string>>;
}

interface BulkMoveParams {
  fileIds?: number[];
  folderIds?: number[];
  /** `null` moves the items to the root of the Media Library. */
  destinationFolderId: number | null;
}

type DataEnvelope<T> = {
  data: T;
};

const isDataEnvelope = <T>(response: T | DataEnvelope<T>): response is DataEnvelope<T> =>
  typeof response === 'object' && response !== null && 'data' in response;

const unwrapData = <T>(response: T | DataEnvelope<T>): T =>
  isDataEnvelope(response) ? response.data : response;

const foldersApi = uploadApi.injectEndpoints({
  endpoints: (builder) => ({
    getFolders: builder.query<Folder[], GetFoldersParams | void>({
      query: (params = {}) => {
        const {
          parentId,
          sort,
          search,
          searchFolderPath,
          filters = [],
          plugins,
        } = params as GetFoldersParams;

        const queryParams: Record<string, unknown> = {
          // Default matches sidebar FolderTree order (server getStructure uses sortBy('name')).
          sort: sort ?? 'name:ASC',
          populate: { parent: true },
          ...(plugins ? { plugins } : {}),
        };

        // List filters (dates) apply in BOTH modes — search composes with them.
        // While searching, the direct-children parent scope gives way to the
        // searched subtree, or to nothing for a global search.
        if (search) {
          // No `page`/`pageSize` is sent, so the endpoint returns every match
          // and callers can treat the array length as the true total. Opting
          // into its pagination is a separate decision.
          queryParams['_q'] = encodeSearchQuery(search);

          const clauses = searchFolderPath
            ? [{ path: { $startsWith: `${searchFolderPath}/` } }, ...filters]
            : filters;

          if (clauses.length > 0) {
            queryParams['filters'] = { $and: clauses };
          }
        } else {
          const parentScope =
            parentId != null ? { parent: { id: parentId } } : { parent: { id: { $null: true } } };

          queryParams['filters'] = {
            $and: [parentScope, ...filters],
          };
        }

        return {
          url: '/upload/folders',
          method: 'GET',
          config: { params: queryParams },
        };
      },
      transformResponse: (response: GetFolders.Response['data']) =>
        unwrapData<GetFolders.Response['data']>(response),
      providesTags: (results) => {
        if (results) {
          return [
            ...results.map(({ id }) => ({ type: 'Folder' as const, id })),
            { type: 'Folder', id: 'LIST' },
          ];
        }
        return [{ type: 'Folder', id: 'LIST' }];
      },
    }),
    createFolder: builder.mutation<CreateFolders.Response['data'], CreateFolders.Request['body']>({
      query: (body) => ({
        url: '/upload/folders',
        method: 'POST',
        data: body,
      }),
      transformResponse: (response: CreateFolders.Response) => response.data,
      invalidatesTags: [
        { type: 'Folder', id: 'LIST' },
        { type: 'Folder', id: 'STRUCTURE' },
      ],
    }),
    updateFolder: builder.mutation<
      UpdateFolder.Response['data'],
      { id: number } & UpdateFolder.Request['body']
    >({
      query: ({ id, ...body }) => ({
        url: `/upload/folders/${id}`,
        method: 'PUT',
        data: body,
      }),
      transformResponse: (response: UpdateFolder.Response) => response.data,
      invalidatesTags: (_result, _error, { id }) => [
        { type: 'Folder', id },
        { type: 'Folder', id: 'LIST' },
        { type: 'Folder', id: 'STRUCTURE' },
      ],
    }),
    /**
     * Hierarchical folder tree used by the FolderTree sidebar. Returned as a
     * single nested array — the server walks the folders table once and
     * assembles parent/child relationships.
     *
     * TODO: filter results like `admin-folder.find` for folder-scoped roles
     * (v1 returns all folders; relies on global `plugin::upload.read`).
     */
    getFolderStructure: builder.query<FolderNode[], void>({
      query: () => ({
        url: '/upload/folder-structure',
        method: 'GET',
      }),
      transformResponse: (response: GetFolderStructure.Response['data']) => response.data,
      providesTags: [{ type: 'Folder', id: 'STRUCTURE' }],
    }),
    /**
     * Flat list of every folder, used to populate the "Location" select in the
     * asset details drawer. No parent filter — we want the entire tree in one
     * query so the select can render any destination folder.
     */
    getAllFolders: builder.query<Folder[], void>({
      query: () => ({
        url: '/upload/folders',
        method: 'GET',
      }),
      transformResponse: (response: GetFolders.Response['data']) =>
        unwrapData<GetFolders.Response['data']>(response ?? []),
      providesTags: (results) => {
        if (results) {
          return [
            ...results.map(({ id }) => ({ type: 'Folder' as const, id })),
            { type: 'Folder' as const, id: 'LIST' },
          ];
        }
        return [{ type: 'Folder' as const, id: 'LIST' }];
      },
    }),
    getFolder: builder.query<FolderWithCounts, { id: number }>({
      query: ({ id }) => ({
        url: `/upload/folders/${id}`,
        method: 'GET',
        config: {
          params: {
            populate: {
              parent: {
                populate: {
                  parent: '*',
                },
              },
              children: { count: true },
              files: { count: true },
            },
          },
        },
      }),
      transformResponse: (response: GetFolder.Response) =>
        response.data as unknown as FolderWithCounts,
      // Also carries the LIST tag so a mutation that changes a folder's file
      // count (upload / delete into it) can refresh the header count by
      // invalidating `{ Folder, LIST }`, without needing the folder id at the
      // mutation site (it's buried in the upload FormData / not passed to the
      // delete).
      providesTags: (_result, _error, { id }) => [
        { type: 'Folder', id },
        { type: 'Folder', id: 'LIST' },
      ],
    }),
    bulkMove: builder.mutation<BulkMoveFolders.Response['data'], BulkMoveParams>({
      query: ({ fileIds = [], folderIds = [], destinationFolderId }) => ({
        url: '/upload/actions/bulk-move',
        method: 'POST',
        data: { fileIds, folderIds, destinationFolderId },
      }),
      transformResponse: (response: BulkMoveFolders.Response) => response.data,
      invalidatesTags: [
        { type: 'Asset', id: 'LIST' },
        { type: 'Folder', id: 'LIST' },
        { type: 'Folder', id: 'STRUCTURE' },
      ],
    }),
  }),
});

export const {
  useCreateFolderMutation,
  useUpdateFolderMutation,
  useGetFoldersQuery,
  useGetFolderQuery,
  useGetAllFoldersQuery,
  useGetFolderStructureQuery,
  useBulkMoveMutation,
} = foldersApi;
