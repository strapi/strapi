import type { Ability } from '@casl/ability';
import type { UID } from '@strapi/types';
import { errors } from '@strapi/utils';
import { getService } from '../utils';
import { getDocumentLocaleAndStatus } from './validation/dimensions';

import {
  validateGenerateUIDInput,
  validateCheckUIDAvailabilityInput,
  validateUIDField,
} from './validation';

/**
 * Both routes compare a value with the uids stored in the content type, so they need the
 * permission to create or update its entries, as the edit view that calls them does.
 */
const checkCanEditContentType = (userAbility: Ability, contentTypeUID: UID.ContentType) => {
  const permissionChecker = getService('permission-checker').create({
    userAbility,
    model: contentTypeUID,
  });

  if (permissionChecker.cannot.create() && permissionChecker.cannot.update()) {
    throw new errors.ForbiddenError();
  }
};

export default {
  async generateUID(ctx: any) {
    const { contentTypeUID, field, data } = await validateGenerateUIDInput(ctx.request.body);

    const { query = {} } = ctx.request;
    const { locale } = await getDocumentLocaleAndStatus(query, contentTypeUID as UID.Schema);

    await validateUIDField(contentTypeUID, field);
    checkCanEditContentType(ctx.state.userAbility, contentTypeUID as UID.ContentType);

    const uidService = getService('uid');

    ctx.body = {
      data: await uidService.generateUIDField({ contentTypeUID, field, data, locale }),
    };
  },

  async checkUIDAvailability(ctx: any) {
    const { contentTypeUID, field, value } = await validateCheckUIDAvailabilityInput(
      ctx.request.body
    );

    const { query = {} } = ctx.request;
    const { locale } = await getDocumentLocaleAndStatus(query, contentTypeUID as UID.Schema);

    await validateUIDField(contentTypeUID, field);
    checkCanEditContentType(ctx.state.userAbility, contentTypeUID as UID.ContentType);

    const uidService = getService('uid');

    const isAvailable = await uidService.checkUIDAvailability({
      contentTypeUID,
      field,
      value,
      locale,
    });

    ctx.body = {
      isAvailable,
      suggestion: !isAvailable
        ? await uidService.findUniqueUID({ contentTypeUID, field, value, locale })
        : null,
    };
  },
};
