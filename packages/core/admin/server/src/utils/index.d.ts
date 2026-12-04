import type { Core } from '@strapi/types';
import type { ImplementationServices } from '../types';
import auth from '../services/auth';
import role from '../services/role';
import user from '../services/user';
import passport from '../services/passport';
import metrics from '../services/metrics';
import encryption from '../services/encryption';
import * as permission from '../services/permission';
import * as contentType from '../services/content-type';
import * as token from '../services/token';
import type { ContentApiTokenService, AdminTokenService } from '../services/api-token';
import * as projectSettings from '../services/project-settings';
import * as transfer from '../services/transfer';
import { homepageService } from '../services/homepage';
import debugDump from '../services/debug-dump';
import formExtensions from '../services/form-extensions';

/**
 * With strict types, the implementation's contract: `findOne` may resolve to `null`. Without them,
 * as on develop, so the declarations emitted from inferred types stay the same.
 */
type RoleService = Core.IsStrict extends true ? ImplementationServices['role'] : typeof role;

/**
 * With strict types, the implementation's contract: the action provider checks permission action
 * IDs. Without them, as on develop.
 */
type PermissionService = Core.IsStrict extends true
  ? ImplementationServices['permission']
  : typeof permission;

type S = {
  role: RoleService;
  user: typeof user;
  passport: typeof passport;
  permission: PermissionService;
  'content-type': typeof contentType;
  token: typeof token;
  auth: typeof auth;
  metrics: typeof metrics;
  /** @deprecated Use 'api-token-content-api' instead */
  'api-token': ContentApiTokenService;
  'api-token-content-api': ContentApiTokenService;
  'api-token-admin': AdminTokenService;
  'project-settings': typeof projectSettings;
  transfer: typeof transfer;
  encryption: typeof encryption;
  'guided-tour': ReturnType<typeof createGuidedTourService>;
  homepage: ReturnType<typeof homepageService>;
  'debug-dump': ReturnType<typeof debugDump>;
  'form-extensions': ReturnType<typeof formExtensions>;
};

type Resolve<T> = T extends (...args: unknown[]) => unknown ? T : { [K in keyof T]: T[K] };

export function getService<T extends keyof S>(name: T): Resolve<S[T]>;
