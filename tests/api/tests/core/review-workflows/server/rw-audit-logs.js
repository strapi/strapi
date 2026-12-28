'use strict';

/**
 * The review workflows service, called in the server. The test plugin's routes are content API
 * routes, so audit logs skip what these actions do, as they skip a call with no request.
 */
module.exports = {
  actions: {
    async createWorkflow({ strapi }, data) {
      const workflow = await strapi
        .plugin('review-workflows')
        .service('workflows')
        .create({ data });
      return { id: workflow.id };
    },
    async deleteWorkflows({ strapi }, { names }) {
      const workflows = await strapi.db.query('plugin::review-workflows.workflow').findMany({
        where: { name: { $in: names } },
        populate: ['stages'],
      });
      for (const workflow of workflows) {
        await strapi.plugin('review-workflows').service('workflows').delete(workflow, {});
      }
    },
  },
};
