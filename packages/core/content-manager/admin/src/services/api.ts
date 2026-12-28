import { adminApi } from '@strapi/admin/strapi-admin';

const contentManagerApi = adminApi.enhanceEndpoints({
  addTagTypes: [
    'ComponentConfiguration',
    'ContentTypesConfiguration',
    'ContentTypeSettings',
    'Document',
    'InitialData',
    'HistoryVersion',
    'Relations',
    'UidAvailability',
    'RecentDocumentList',
    'GuidedTourMeta',
    // Every document mutation must keep invalidating this tag: the homepage
    // counts, and the Media Library's usage filter (upload's `getAssets`), rely
    // on it to refresh after an entry changes.
    'CountDocuments',
    'UpcomingReleasesList',
    'AILocalizationJobs',
    'Locale',
  ],
});

export { contentManagerApi };
