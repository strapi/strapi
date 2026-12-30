'use strict';

const { checkBadRequest } = require('../../../utils');

const usersPermissionsUserUID = 'plugin::users-permissions.user';

module.exports = ({ nexus, strapi }) => {
  const { nonNull } = nexus;
  const { getEntityResponseName } = strapi.plugin('graphql').service('utils').naming;

  const userContentType = strapi.getModel(usersPermissionsUserUID);

  const responseName = getEntityResponseName(userContentType);

  return {
    type: nonNull(responseName),

    args: {
      id: 'ID',
      documentId: 'ID',
    },

    description: 'Delete an existing user',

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
        // controller keeps its current behavior.
        const user = await strapi.db
          .query(usersPermissionsUserUID)
          .findOne({ where: { documentId: args.documentId }, select: ['id'] });

        id = user ? user.id : args.documentId;
      }

      koaContext.params = { id };

      await strapi.plugin('users-permissions').controller('user').destroy(koaContext);

      checkBadRequest(koaContext.body);

      return {
        value: koaContext.body,
        info: { args, resourceUID: 'plugin::users-permissions.user' },
      };
    },
  };
};
