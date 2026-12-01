'use strict';

/**
 * Simulates a slow database: moving entries to another stage (`updateEntitiesStage` of the review
 * workflows stages service) waits 100 ms first. `restore` puts the original back and returns how
 * many calls it saw.
 */
let original = null;
let calls = 0;

module.exports = {
  actions: {
    slowDown({ strapi }) {
      const stages = strapi.plugin('review-workflows').service('stages');
      original = stages.updateEntitiesStage;
      calls = 0;
      stages.updateEntitiesStage = async (...args) => {
        calls += 1;
        await new Promise((resolve) => {
          setTimeout(resolve, 100);
        });
        return original.apply(stages, args);
      };
    },
    restore({ strapi }) {
      const stages = strapi.plugin('review-workflows').service('stages');
      if (original) {
        stages.updateEntitiesStage = original;
        original = null;
      }
      return calls;
    },
  },
};
