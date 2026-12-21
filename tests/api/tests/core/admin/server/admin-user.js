'use strict';

const rolesJoinTable = (strapi) => strapi.db.metadata.get('admin::user').attributes.roles.joinTable;

module.exports = {
  actions: {
    // The join table rows of a role and its users, in the order of the users of the role
    async roleUserRows({ strapi }, { roleId }) {
      const { name, inverseJoinColumn, inverseOrderColumnName } = rolesJoinTable(strapi);

      const rows = await strapi.db
        .getConnection()
        .from(name)
        .select(['id', inverseOrderColumnName])
        .where(inverseJoinColumn.name, roleId)
        .orderBy(inverseOrderColumnName, 'asc');

      return rows.map((row) => ({ id: row.id, order: row[inverseOrderColumnName] }));
    },

    async setRoleUserOrder({ strapi }, { rowId, order }) {
      const { name, inverseOrderColumnName } = rolesJoinTable(strapi);

      await strapi.db
        .getConnection()
        .from(name)
        .where('id', rowId)
        .update({ [inverseOrderColumnName]: order });
    },
  },
};
