import type { Core } from '@strapi/types';
import z from 'zod/v4';
import { UsersPermissionsRouteValidator } from './validation';

export default (): Core.RouteInput[] => {
  const validator = new UsersPermissionsRouteValidator();

  return [
    {
      method: 'GET',
      path: '/users/count',
      handler: 'user.count',
      config: {
        prefix: '',
      },
      request: {
        query: {
          filters: validator.filters.optional(),
        },
      },
      response: z.number(),
    },
    {
      method: 'GET',
      path: '/users',
      handler: 'user.find',
      config: {
        prefix: '',
      },
      request: {
        query: {
          fields: validator.queryFields.optional(),
          populate: validator.queryPopulate.optional(),
          sort: validator.querySort.optional(),
          pagination: validator.pagination.optional(),
          filters: validator.filters.optional(),
        },
      },
      response: z.array(validator.userSchema),
    },
    {
      method: 'GET',
      path: '/users/me',
      handler: 'user.me',
      config: {
        prefix: '',
      },
      request: {
        query: {
          fields: validator.queryFields.optional(),
          populate: validator.queryPopulate.optional(),
        },
      },
      response: validator.userSchema,
    },
    {
      method: 'GET',
      path: '/users/:id',
      handler: 'user.findOne',
      config: {
        prefix: '',
      },
      request: {
        params: {
          id: validator.userIdParam,
        },
        query: {
          fields: validator.queryFields.optional(),
          populate: validator.queryPopulate.optional(),
        },
      },
      response: validator.userSchema,
    },
    {
      method: 'POST',
      path: '/users',
      handler: 'user.create',
      config: {
        prefix: '',
      },
      request: {
        body: { 'application/json': validator.createUserBodySchema },
      },
      response: validator.userSchema,
      responseStatus: 201,
    },
    {
      method: 'PUT',
      path: '/users/:id',
      handler: 'user.update',
      config: {
        prefix: '',
      },
      request: {
        params: {
          id: validator.userIdParam,
        },
        body: { 'application/json': validator.updateUserBodySchema },
      },
      response: validator.userSchema,
    },
    {
      method: 'DELETE',
      path: '/users/:id',
      handler: 'user.destroy',
      config: {
        prefix: '',
      },
      request: {
        params: {
          id: validator.userIdParam,
        },
      },
      response: validator.userSchema,
    },
  ];
};
