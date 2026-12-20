import { i18nApi } from './api';

import type { Modules } from '@strapi/types';

const SINGLE_TYPES = 'single-types';

interface GetLocaleDraftsParams {
  collectionType: string;
  model: string;
  documentId?: string;
  locales: string[];
}

type LocaleDrafts = Record<string, Modules.Documents.AnyDocument>;

const localeDraftsApi = i18nApi.injectEndpoints({
  endpoints: (builder) => ({
    /**
     * The drafts of a document in several locales, by locale. A locale that cannot be loaded,
     * for example because the user is not allowed to read it, is left out.
     */
    getLocaleDrafts: builder.query<LocaleDrafts, GetLocaleDraftsParams>({
      async queryFn(
        { collectionType, model, documentId, locales },
        _api,
        _extraOptions,
        baseQuery
      ) {
        const url =
          collectionType === SINGLE_TYPES
            ? `/content-manager/${collectionType}/${model}`
            : `/content-manager/${collectionType}/${model}/${documentId}`;

        const drafts: LocaleDrafts = {};

        await Promise.all(
          locales.map(async (locale) => {
            const { data } = await baseQuery({
              url,
              method: 'GET',
              config: { params: { locale, status: 'draft' } },
            });
            const draft = (data as { data?: Modules.Documents.AnyDocument } | undefined)?.data;

            if (draft?.documentId) {
              drafts[locale] = draft;
            }
          })
        );

        return { data: drafts };
      },
    }),
  }),
});

export const { useGetLocaleDraftsQuery } = localeDraftsApi;
