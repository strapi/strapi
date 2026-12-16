import { expect } from 'vitest';

import type { Client } from '../../../../helpers';

type RolePermissions = Record<
  string,
  { controllers?: Record<string, Record<string, { enabled: boolean; policy: string }>> }
>;

/**
 * Enable actions of a Users & Permissions controller (`auth`, `user`…) for the role of a type
 * (`public`, `authenticated`), through the admin API the Users & Permissions settings use.
 */
export const enableRoleActions = async (
  adminRq: Client,
  roleType: string,
  controller: string,
  actions: string[]
) => {
  const list = await adminRq.get('/users-permissions/roles');
  expect(list.status).toBe(200);
  const { id } = list.body.roles.find((role: { type: string }) => role.type === roleType);

  const current = await adminRq.get(`/users-permissions/roles/${id}`);
  expect(current.status).toBe(200);
  const permissions: RolePermissions = current.body.role.permissions;

  const plugin = permissions['plugin::users-permissions'] ?? { controllers: {} };
  const controllers = plugin.controllers ?? {};
  const controllerActions = controllers[controller] ?? {};
  for (const action of actions) {
    controllerActions[action] = { enabled: true, policy: '' };
  }
  permissions['plugin::users-permissions'] = {
    ...plugin,
    controllers: { ...controllers, [controller]: controllerActions },
  };

  const res = await adminRq.put(`/users-permissions/roles/${id}`, { body: { permissions } });
  expect(res.status).toBe(200);
};
