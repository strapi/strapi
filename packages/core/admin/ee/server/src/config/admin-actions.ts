import type { Core } from '@strapi/types';

// With strict types, `satisfies` keeps the literals, so the IDs are checked. Without, the list has the
// type it has on develop.
type ActionList = Core.IsStrict extends true
  ? readonly Record<string, '' | (string & NonNullable<unknown>) | readonly unknown[]>[]
  : unknown;

export default {
  sso: [
    {
      uid: 'provider-login.read',
      displayName: 'Read',
      pluginName: 'admin',
      section: 'settings',
      category: 'single sign on',
      subCategory: 'options',
    },
    {
      uid: 'provider-login.update',
      displayName: 'Update',
      pluginName: 'admin',
      section: 'settings',
      category: 'single sign on',
      subCategory: 'options',
    },
  ] satisfies ActionList,
  auditLogs: [
    {
      uid: 'audit-logs.read',
      displayName: 'Read',
      pluginName: 'admin',
      section: 'settings',
      category: 'audit logs',
      subCategory: 'options',
    },
    {
      uid: 'audit-logs.export',
      displayName: 'Export',
      pluginName: 'admin',
      section: 'settings',
      category: 'audit logs',
      subCategory: 'options',
    },
  ] satisfies ActionList,
};
