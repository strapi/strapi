import rateLimit from './rateLimit';
import dataTransfer from './data-transfer';

export { default as rateLimit } from './rateLimit';
export { default as mfaRateLimit } from './mfa-rate-limit';
export { default as dataTransfer } from './data-transfer';

// `admin::mfa-rate-limit` is registered by the two-factor feature, only with its flag on
// (`mfa/index.ts`)
export default {
  rateLimit,
  'data-transfer': dataTransfer,
};
