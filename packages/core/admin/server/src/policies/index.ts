import isAuthenticatedAdmin from './isAuthenticatedAdmin';
import hasPermissions from './hasPermissions';
import isTelemetryEnabled from './isTelemetryEnabled';

// `admin::isMfaEnabled` and `admin::isSessionAuthenticated` are registered by the two-factor feature, only with its flag on (`mfa/index.ts`)
export default { isAuthenticatedAdmin, hasPermissions, isTelemetryEnabled };
