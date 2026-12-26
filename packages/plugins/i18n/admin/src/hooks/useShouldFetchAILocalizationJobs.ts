import { useGetSettingsQuery } from '../services/settings';

import { useI18n } from './useI18n';

interface UseShouldFetchAILocalizationJobsOptions {
  documentId?: string;
  collectionType?: string;
}

/**
 * Whether the AI localization jobs endpoint can return a job for the current document.
 * Mirrors the conditions the server checks (AI localizations enabled and available), and
 * also requires a localized content type and, for collection types, a persisted document.
 */
export const useShouldFetchAILocalizationJobs = ({
  documentId,
  collectionType,
}: UseShouldFetchAILocalizationJobsOptions) => {
  const { data: settings } = useGetSettingsQuery();
  const { hasI18n } = useI18n();

  const isAIEnabled =
    settings?.data?.aiLocalizations === true && settings?.data?.aiLocalizationsAvailable === true;
  const hasDocument = collectionType === 'single-types' || !!documentId;

  return isAIEnabled && hasI18n && hasDocument;
};
