import type { Core } from '@strapi/types';
import { createContentApiRoutesFactory, type ContentApiRoutesFactory } from '@strapi/utils';
import authRoutes from './auth';
import userRoutes from './user';
import roleRoutes from './role';
import permissionsRoutes from './permissions';

// The factory also exposes `routes`, where an extension pushes its own content-api routes.
const createContentApiRoutes = createContentApiRoutesFactory(() => {
  return [...authRoutes(), ...userRoutes(), ...roleRoutes(), ...permissionsRoutes()];
}) as ContentApiRoutesFactory<Core.RouteInput[]>;

export default createContentApiRoutes;
