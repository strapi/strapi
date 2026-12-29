'use strict';

const { toPlainObject } = require('lodash');

const { checkBadRequest } = require('../../../utils');

const usersPermissionsUserUID = 'plugin::users-permissions.user';

module.exports = ({ nexus, strapi }) => {
  const { nonNull } = nexus;
  const { getContentTypeInputName, getEntityResponseName } = strapi
    .plugin('graphql')
    .service('utils').naming;

  const userContentType = strapi.getModel(usersPermissionsUserUID);

  const userInputName = getContentTypeInputName(userContentType);
  const responseName = getEntityResponseName(userContentType);

  return {
    type: nonNull(responseName),

    args: {
      id: 'ID',
      documentId: 'ID',
      data: nonNull(userInputName),
    },

    description: 'Update an existing user',

    async resolve(parent, args, context) {
      const { koaContext } = context;

      if (!args.id && !args.documentId) {
        throw new Error('Either id or documentId must be provided');
      }

      let id = args.id;

      if (args.documentId) {
        // The REST controller addresses users by numeric id, so resolve the
        // documentId to the entry id first. documentId wins when both are
        // provided. Unknown documentIds fall back to the raw value so the
        // controller keeps its not-found behavior.
        const user = await strapi.db
          .query(usersPermissionsUserUID)
          .findOne({ where: { documentId: args.documentId }, select: ['id'] });

        id = user ? user.id : args.documentId;
      }

      koaContext.params = { id };
      koaContext.request.body = toPlainObject(args.data);

      await strapi.plugin('users-permissions').controller('user').update(koaContext);

      checkBadRequest(koaContext.body);

      return {
        value: koaContext.body,
        info: { args, resourceUID: 'plugin::users-permissions.user' },
      };
    },
  };
};
