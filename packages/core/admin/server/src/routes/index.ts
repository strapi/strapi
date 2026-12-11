import type { Core } from '@strapi/types';

import admin from './admin';
import authentication from './authentication';
import permissions from './permissions';
import users from './users';
import roles from './roles';
import webhooks from './webhooks';
import apiTokens from './api-tokens';
import adminTokens from './admin-tokens';
import contentApi from './content-api';
import transfer from './transfer';
import homepage from './homepage';
import aiRoutes from '../ai/routes/ai';
import mfa from './mfa';
import loginMfa from './login-mfa';
import securitySettings from './security-settings';
import { resetPasswordRoutes } from './reset-password';
import { isMfaFlagOn } from '../mfa/flag';

const routes = {
  admin: {
    type: 'admin',
    routes: [
      ...admin,
      ...authentication,
      ...permissions,
      ...users,
      ...roles,
      ...webhooks,
      ...apiTokens,
      ...adminTokens,
      ...contentApi,
      ...transfer,
      ...homepage,
      ...aiRoutes.routes,
    ],
  },
  /**
   * Two-factor authentication, behind its future flag: with the flag off none of these routes
   * exist. Separate routers rather than a callback on `admin`, which `server/src/index.ts`
   * deep-merges with the EE routes; a callback there would break that merge.
   */
  mfa: ({ strapi }: { strapi: Core.Strapi }) => ({
    type: 'admin',
    routes: isMfaFlagOn(strapi) ? [...loginMfa, ...mfa, ...securitySettings] : [],
  }),
  'reset-password': ({ strapi }: { strapi: Core.Strapi }) => ({
    type: 'admin',
    routes: resetPasswordRoutes(isMfaFlagOn(strapi)),
  }),
};

export default routes;
