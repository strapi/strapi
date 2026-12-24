import type { Core, Struct, Utils, UID } from '@strapi/types';
import type Koa from 'koa';

import { createWriteGuard } from './write-guard';

interface Options {
  contentType: Struct.CollectionTypeSchema;
}

/**
 *
 * Returns a collection type controller to handle default core-api actions
 */
const createCollectionTypeController = ({
  contentType,
}: Options): Utils.PartialWithThis<Core.CoreAPI.Controller.CollectionType> => {
  const uid = contentType.uid as UID.Service;
  const guard = createWriteGuard(contentType);

  // TODO: transform into a class
  return {
    /**
     * Retrieve records.
     */
    async find(ctx) {
      await this.validateQuery(ctx);
      const sanitizedQuery = await this.sanitizeQuery(ctx);

      const { results, pagination } = await strapi.service(uid).find(sanitizedQuery);
      const sanitizedResults = await this.sanitizeOutput(results, ctx);
      return this.transformResponse(sanitizedResults, { pagination });
    },

    /**
     * Retrieve a record
     */
    async findOne(ctx) {
      const { id } = ctx.params;
      await this.validateQuery(ctx);
      const sanitizedQuery = await this.sanitizeQuery(ctx);

      const entity = await strapi.service(uid).findOne(id, sanitizedQuery);
      const sanitizedEntity = await this.sanitizeOutput(entity, ctx);

      return this.transformResponse(sanitizedEntity);
    },

    /**
     * Create a record.
     */
    async create(ctx) {
      const entity = await guard.write(ctx, {
        action: 'create',

        // The status the write resolved to is put in the query before it is validated and
        // sanitized: a caller without `publish` writes a draft
        prepareQuery: async (step) => {
          guard.putStatusInQuery(ctx, step);
          await this.validateQuery(ctx);

          return this.sanitizeQuery(ctx);
        },

        prepareInput: async () => {
          const data = guard.bodyData(ctx);

          guard.markInputAction(ctx, 'create');

          await this.validateInput(data, ctx);

          return this.sanitizeInput(data, ctx);
        },
      });

      const sanitizedEntity = await this.sanitizeOutput(entity, ctx);

      ctx.status = 201;
      return this.transformResponse(sanitizedEntity);
    },

    /**
     * Update a record.
     */
    async update(ctx: Koa.Context) {
      const entity = await guard.write(ctx, {
        action: 'update',
        documentId: ctx.params.id,

        prepareQuery: async (step) => {
          guard.putStatusInQuery(ctx, step);
          await this.validateQuery(ctx);

          return this.sanitizeQuery(ctx);
        },

        prepareInput: async (step) => {
          const data = guard.bodyData(ctx);

          if (step.creates) {
            guard.markCreates(ctx);
          }

          guard.markInputAction(ctx, 'update');

          await this.validateInput(data, ctx);

          return this.sanitizeInput(data, ctx);
        },
      });

      const sanitizedEntity = await this.sanitizeOutput(entity, ctx);

      return this.transformResponse(sanitizedEntity);
    },

    /**
     * Destroy a record.
     */
    async delete(ctx) {
      await guard.write(ctx, {
        action: 'delete',
        documentId: ctx.params.id,

        prepareQuery: async () => {
          await this.validateQuery(ctx);

          return this.sanitizeQuery(ctx);
        },
      });

      ctx.status = 204;
    },
  };
};

export { createCollectionTypeController };
