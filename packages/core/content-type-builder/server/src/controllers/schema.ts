import type { Context } from 'koa';
import { isEmpty } from 'lodash';
import type { Core } from '@strapi/types';

import { getService } from '../utils';
import { scheduleReloadAfterOutboundTelemetry } from '../utils/reload-after-telemetry';
import {
  getUpdateSchemaEventProperties,
  getUpdateSchemaEvents,
  type UpdateSchemaEventProperties,
} from '../utils/update-schema-telemetry';
import { validateUpdateSchema } from './validation/schema';

export default (({ strapi }: { strapi: Core.Strapi }) => {
  const internals = {
    isUpdating: false,
    // Held from the first line of updateSchema until it returns. isUpdating
    // means this request turned the watcher off, so it cannot be claimed
    // before validation.
    hasRequestInFlight: false,
  };

  return {
    async getSchema(ctx: Context) {
      const schema = await getService('schema').getSchema();
      // Only a literal `true` enforces required relations and media; the document service rejects other non-boolean values.
      const strictRelations = strapi.config.get('api.documents.strictRelations') === true;

      ctx.send({ data: { ...schema, settings: { ...schema.settings, strictRelations } } });
    },

    async updateSchema(ctx: Context) {
      if (internals.isUpdating === true || internals.hasRequestInFlight === true) {
        return ctx.conflict('Schema update is already in progress.');
      }

      // Claim the in-process lock before any await. Validation and the schema
      // write both yield, so a check that happens only after those awaits lets
      // a second request pass the guard and apply a second update.
      internals.hasRequestInFlight = true;

      // Stays undefined when the payload is invalid, so the failure event has no counts
      let eventProperties: UpdateSchemaEventProperties | undefined;

      try {
        const { data } = await validateUpdateSchema(ctx.request.body);

        if (
          isEmpty(data.components) &&
          isEmpty(data.contentTypes) &&
          isEmpty(data.contentStructure)
        ) {
          ctx.body = {};
          return;
        }

        eventProperties = getUpdateSchemaEventProperties(data);
        // Read the current content types before the write changes them
        const events = getUpdateSchemaEvents(data, strapi.contentTypes);

        internals.isUpdating = true;
        strapi.reload.isWatching = false;

        await getService('schema').updateSchema(data);

        // Sent from the server because ad blockers drop events sent from the browser
        const telemetryPromise = Promise.allSettled([
          strapi.telemetry.send('didUpdateCTBSchemaBatch', {
            eventProperties: { ...eventProperties, success: true },
          }),
          ...events.map(({ name, eventProperties: properties }) =>
            strapi.telemetry.send(name, { eventProperties: properties })
          ),
        ]);

        // NOTE: we do not set isUpdating to false here.
        // We want to wait for the server to restart to get the isUpdate = false only
        scheduleReloadAfterOutboundTelemetry(strapi, telemetryPromise);

        ctx.body = {};
      } catch (error) {
        // The server does not restart for a refused save: only later file changes restart it
        if (internals.isUpdating === true) {
          strapi.reload.resumeWatching();
        }

        internals.isUpdating = false;

        strapi.telemetry
          .send('didUpdateCTBSchemaBatch', {
            eventProperties: { ...eventProperties, success: false },
          })
          .catch(() => {});

        const errorMessage = error instanceof Error ? error.message : String(error);
        return ctx.send({ error: errorMessage }, 400);
      } finally {
        internals.hasRequestInFlight = false;
      }
    },

    async getUpdateSchemaStatus(ctx: Context) {
      ctx.send({ data: { isUpdating: internals.isUpdating } });
    },
  };
}) satisfies Core.ControllerFactory<'plugin::content-type-builder.schema'>;
