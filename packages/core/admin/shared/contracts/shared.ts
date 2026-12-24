import type { Data, Struct, UID } from '@strapi/types';

export interface Entity {
  id: Data.ID;
  createdAt: string;
  updatedAt: string;
}

export interface Permission extends Entity {
  action: string;
  actionParameters: object;
  subject?: string | null;
  properties: {
    fields?: string[];
    locales?: string[] | null;
    [key: string]: any;
  };
  conditions: string[];
}

export interface AdminUser extends Entity {
  firstname?: string;
  lastname?: string;
  username?: string;
  email?: string;
  password?: string;
  resetPasswordToken?: string | null;
  resetPasswordTokenExpiresAt?: string | Date | null;
  registrationToken?: string | null;
  registrationTokenExpiresAt?: string | Date | null;
  isActive: boolean;
  roles: AdminRole[];
  blocked: boolean;
  preferedLanguage?: string;
}

/**
 * The values of the fields plugins add to a core admin form, by plugin id. Core hands them to
 * the plugins and stores none of them.
 */
export type PluginInputValues = Record<string, unknown>;

export type AdminUserCreationPayload = Omit<
  AdminUser,
  keyof Entity | 'roles' | 'isActive' | 'blocked'
> & {
  roles: Data.ID[];
};

export type AdminUserUpdatePayload = Omit<AdminUser, keyof Entity | 'roles'> & {
  roles: Data.ID[];
};

export type SanitizedAdminUser = Omit<
  AdminUser,
  | 'password'
  | 'resetPasswordToken'
  | 'resetPasswordTokenExpiresAt'
  | 'registrationTokenExpiresAt'
  | 'roles'
> & {
  roles: SanitizedAdminRole[];
};

export type AdminTokenOwner = Pick<
  AdminUser,
  'id' | 'firstname' | 'lastname' | 'username' | 'email'
>;
export interface AdminRole extends Entity {
  name: string;
  code: string;
  description?: string;
  users: AdminUser[];
  permissions: Permission[];
}

export type SanitizedAdminRole = Omit<
  AdminRole,
  'users' | 'permissions' | 'createdAt' | 'updatedAt'
>;

export interface Pagination {
  page: number;
  pageSize: number;
  pageCount: number;
  total: number;
}

export interface FieldContentSourceMap {
  path: string;
  type: Struct.SchemaAttributes[string]['type'];
  documentId: string;
  locale: string | null;
  model?: UID.Schema;
  kind?: Struct.ContentTypeKind;
  fieldPath?: string;
}
