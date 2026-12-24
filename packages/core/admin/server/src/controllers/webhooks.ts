import type { Context } from 'koa';
import _ from 'lodash';

import { yup, validateYupSchema, emitAudit, errors } from '@strapi/utils';

import type { Modules } from '@strapi/types';

import { AUDITED_EVENTS, getWebhookChanges, toAuditedWebhook } from '../audit-logs/webhooks';
import constants from '../services/constants';

import {
  CreateWebhook,
  DeleteWebhook,
  DeleteWebhooks,
  GetWebhook,
  UpdateWebhook,
  TriggerWebhook,
  GetWebhooks,
} from '../../../shared/contracts/webhooks';

const urlRegex =
  /^(?:([a-z0-9+.-]+):\/\/)(?:\S+(?::\S*)?@)?(?:(?:[1-9]\d?|1\d\d|2[01]\d|22[0-3])(?:\.(?:1?\d{1,2}|2[0-4]\d|25[0-5])){2}(?:\.(?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-4]))|(?:(?:[a-z\u00a1-\uffff0-9_]-*)*[a-z\u00a1-\uffff0-9_]+)(?:\.(?:[a-z\u00a1-\uffff0-9_]-*)*[a-z\u00a1-\uffff0-9_]+)*\.?)(?::\d{2,5})?(?:[/?#]\S*)?$/;

const webhookValidator = yup
  .object({
    name: yup.string().max(constants.WEBHOOK_NAME_MAX_LENGTH).required(),
    url: yup
      .string()
      .matches(urlRegex, 'url must be a valid URL')
      .required()
      // The regex accepts some URLs that can't be parsed, such as one with a port above 65535
      .test('is-parsable-url', 'url must be a valid URL', (url) => !url || URL.canParse(url)),
    headers: yup.lazy((data) => {
      if (typeof data !== 'object') {
        return yup.object().required();
      }

      return yup
        .object(
          // @ts-expect-error lodash types
          _.mapValues(data, () => {
            yup.string().min(1).required();
          })
        )
        .required();
    }),
    events: yup.array().of(yup.string()).required(),
    contentTypeEvents: yup.lazy((data) =>
      yup.object(
        _.isPlainObject(data)
          ? _.mapValues(data, () => yup.array().of(yup.string().required()).required())
          : {}
      )
    ),
  })
  .noUnknown();

const updateWebhookValidator = webhookValidator.shape({
  isEnabled: yup.boolean(),
});

type ContentTypeEvents = Modules.WebhookStore.Webhook['contentTypeEvents'];

/**
 * Applies the destination checks in `server.webhooks.destinationChecks`. In production the three
 * block options are on by default; elsewhere every check is off unless an operator turns it on.
 * The details name the option that blocks the URL, which the admin uses to show a translated
 * message.
 */
const validateDestination = async (url: string) => {
  const blocked = await strapi.get('webhookRunner').checkDestination(url);

  if (blocked) {
    const { message, ...details } = blocked;

    throw new errors.ApplicationError(message, details);
  }
};

/**
 * Content types already saved on the webhook are not checked, so that a webhook can still be
 * updated after one of its content types has been deleted.
 */
const validateContentTypes = (
  contentTypeEvents: ContentTypeEvents = {},
  savedContentTypeEvents: ContentTypeEvents = {}
) => {
  Object.keys(contentTypeEvents).forEach((uid) => {
    if (Object.hasOwn(strapi.contentTypes, uid) || Object.hasOwn(savedContentTypeEvents, uid)) {
      return;
    }

    throw new errors.ValidationError(`Content type ${uid} does not exist`);
  });
};

export default {
  async listWebhooks(ctx: Context) {
    const webhooks = await strapi.get('webhookStore').findWebhooks();
    ctx.send({ data: webhooks } satisfies GetWebhooks.Response);
  },

  async getWebhook(ctx: Context) {
    const { id } = ctx.params;
    const webhook = await strapi.get('webhookStore').findWebhook(id);

    if (!webhook) {
      return ctx.notFound('webhook.notFound');
    }

    ctx.send({ data: webhook } satisfies GetWebhook.Response);
  },

  async createWebhook(ctx: Context) {
    const { body } = ctx.request as CreateWebhook.Request;

    await validateYupSchema(webhookValidator)(body);
    validateContentTypes(body.contentTypeEvents);
    await validateDestination(body.url);

    const webhook = await strapi.get('webhookStore').createWebhook(body);

    strapi.get('webhookRunner').add(webhook);

    await emitAudit({ strapi }, AUDITED_EVENTS.WEBHOOK_CREATE, toAuditedWebhook(webhook));

    ctx.created({ data: webhook } satisfies CreateWebhook.Response);
  },

  async updateWebhook(ctx: Context) {
    const { id } = ctx.params as UpdateWebhook.Params;
    const { body } = ctx.request as UpdateWebhook.Request;

    await validateYupSchema(updateWebhookValidator)(body);

    const webhook = await strapi.get('webhookStore').findWebhook(id);

    if (!webhook) {
      return ctx.notFound('webhook.notFound');
    }

    validateContentTypes(body.contentTypeEvents, webhook.contentTypeEvents);

    // A webhook saved before a check was turned on can still be edited, or disabled, as long as
    // its URL stays the same
    if (body.url !== undefined && body.url !== webhook.url) {
      await validateDestination(body.url);
    }

    const updatedWebhook = await strapi.get('webhookStore').updateWebhook(id, {
      ...webhook,
      ...body,
    });

    if (!updatedWebhook) {
      return ctx.notFound('webhook.notFound');
    }

    strapi.get('webhookRunner').update(updatedWebhook);

    const changes = getWebhookChanges(webhook, updatedWebhook);

    if (!_.isEmpty(changes)) {
      await emitAudit({ strapi }, AUDITED_EVENTS.WEBHOOK_UPDATE, {
        webhookId: updatedWebhook.id,
        name: updatedWebhook.name,
        changes,
      });
    }

    ctx.send({ data: updatedWebhook } satisfies UpdateWebhook.Response);
  },

  async deleteWebhook(ctx: Context) {
    const { id } = ctx.params;
    const webhook = await strapi.get('webhookStore').findWebhook(id);

    if (!webhook) {
      return ctx.notFound('webhook.notFound');
    }

    await strapi.get('webhookStore').deleteWebhook(id);

    strapi.get('webhookRunner').remove(webhook);

    await emitAudit({ strapi }, AUDITED_EVENTS.WEBHOOK_DELETE, {
      webhookId: webhook.id,
      name: webhook.name,
    });

    ctx.body = { data: webhook } satisfies DeleteWebhook.Response;
  },

  async deleteWebhooks(ctx: Context) {
    const { ids } = ctx.request.body as DeleteWebhooks.Request['body'];

    if (!Array.isArray(ids) || ids.length === 0) {
      return ctx.badRequest('ids must be an array of id');
    }

    for (const id of ids) {
      const webhook = await strapi.get('webhookStore').findWebhook(id);

      if (webhook) {
        await strapi.get('webhookStore').deleteWebhook(id);
        strapi.get('webhookRunner').remove(webhook);

        await emitAudit({ strapi }, AUDITED_EVENTS.WEBHOOK_DELETE, {
          webhookId: webhook.id,
          name: webhook.name,
        });
      }
    }

    ctx.send({ data: ids } satisfies DeleteWebhooks.Response);
  },

  async triggerWebhook(ctx: Context) {
    const { id } = ctx.params;

    const webhook = await strapi.get('webhookStore').findWebhook(id);

    const response = await strapi
      .get('webhookRunner')
      .run(webhook as Modules.WebhookStore.Webhook, 'trigger-test', {});

    ctx.body = { data: response } satisfies TriggerWebhook.Response;
  },
};
