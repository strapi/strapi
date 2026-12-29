/**
 * Libre Strapi has no Enterprise Edition. These exports keep the `@strapi/admin/strapi-admin/ee`
 * entry working for the packages and plugins that import it, and answer as an app without a license.
 */

interface License {
  isTrial?: boolean;
}

interface AiQueryOptions {
  skip?: boolean;
  refetchOnMountOrArgChange?: boolean;
}

const refetch = () => {};

const LICENSE_LIMITS: { license?: License; isError: boolean; isLoading: boolean } = {
  license: undefined,
  isError: false,
  isLoading: false,
};

const AI_USAGE = { data: undefined, refetch };

const AI_FEATURE_CONFIG: { data?: { isAiI18nConfigured?: boolean }; refetch: () => void } = {
  data: undefined,
  refetch,
};

export const useLicenseLimits = () => LICENSE_LIMITS;
export const useAIAvailability = (): boolean => false;
export const useGetAiUsageQuery = (_arg?: undefined, _options?: AiQueryOptions) => AI_USAGE;
export const useGetAiFeatureConfigQuery = (_arg?: undefined, _options?: AiQueryOptions) =>
  AI_FEATURE_CONFIG;
export { useEnterprise } from './hooks/useEnterprise';
