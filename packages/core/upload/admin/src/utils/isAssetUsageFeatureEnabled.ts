import { ASSET_USAGE_FUTURE_FLAG } from '../../../shared/constants';

export const isAssetUsageFeatureEnabled = () =>
  window.strapi.future.isEnabled(ASSET_USAGE_FUTURE_FLAG) === true;
