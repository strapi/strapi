import type { Struct, Core, Utils, UID } from '@strapi/types';

import { createWriteGuard } from './write-guard';

interface Options {
  contentType: Struct.SingleTypeSchema;
}

/**
 * Returns a single type controller to handle default core-api actions
 */
const createSingleTypeController = ({
  contentType,
}: Options): Utils.PartialWithThis<Core.CoreAPI.Controller.SingleType> => {
  const uid = contentType.uid as UID.Service;
  const guard = createWriteGuard(contentType);

  // TODO: transform into a class
  return {
    /**
     * Retrieve single type content
     *
     */
    async find(ctx) {
      await this.validateQuery(ctx);
      const sanitizedQuery = await this.sanitizeQuery(ctx);

      const entity = await strapi.service(uid).find(sanitizedQuery);

      const sanitizedEntity = await this.sanitizeOutput(entity, ctx);

      return this.transformResponse(sanitizedEntity);
    },

    /**
     * create or update single type content.
     */
    async update(ctx) {
      const entity = await guard.write(ctx, {
        action: 'update',

        // The status the write resolved to is put in the query before it is validated and
        // sanitized: a caller without `publish` writes a draft
        prepareQuery: async (step) => {
          guard.putStatusInQuery(ctx, step);
          await this.validateQuery(ctx);

          return this.sanitizeQuery(ctx);
        },

        prepareInput: async (step) => {
          const data = guard.bodyData(ctx);

          // The first document, or a locale the document has none in, is created by the update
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

    async delete(ctx) {
      await guard.write(ctx, {
        action: 'delete',

        prepareQuery: async () => {
          await this.validateQuery(ctx);

          return this.sanitizeQuery(ctx);
        },
      });

      ctx.status = 204;
    },
  };
};

export { createSingleTypeController };
