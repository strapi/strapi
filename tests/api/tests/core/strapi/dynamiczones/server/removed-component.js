'use strict';

const CT_UID = 'api::zonewithremovedblock.zonewithremovedblock';

module.exports = {
  actions: {
    zoneComponents({ strapi }) {
      return strapi.getModel(CT_UID).attributes.zone.components;
    },
  },
};
