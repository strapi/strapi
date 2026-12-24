/**
 * The shape `strapi.get('models').add` takes: `Model` from `@strapi/database`, which this package
 * does not depend on. Kept to the keys the two-factor models use.
 */
export interface MfaModel {
  uid: string;
  tableName: string;
  singularName: string;
  attributes: Record<string, Record<string, unknown>>;
  indexes?: Array<{ name: string; columns: string[]; type?: 'unique' | null }>;
  foreignKeys?: Array<{
    name: string;
    columns: string[];
    referencedTable: string;
    referencedColumns: string[];
    onDelete?: string | null;
  }>;
}

/**
 * `admin_users.id` is an unsigned increment on MySQL, and a foreign key there needs a column of the
 * same signedness.
 */
export const userIdAttribute = (options: { unique?: boolean } = {}) => ({
  type: 'integer',
  column: { unsigned: true, notNullable: true, ...(options.unique ? { unique: true } : {}) },
});

/**
 * The owning user, so a row goes with its user even while the future flag is off and the
 * `admin::user` lifecycles that purge two-factor data are not subscribed. The boot reconcile
 * covers a database that does not enforce it.
 */
export const userForeignKey = (tableName: string) => ({
  name: `${tableName}_user_fk`,
  columns: ['user_id'],
  referencedTable: 'admin_users',
  referencedColumns: ['id'],
  onDelete: 'CASCADE',
});

/** Internal models get no timestamps of their own: the column is declared wherever one is read. */
export const createdAtAttribute = () => ({ type: 'datetime', default: () => new Date() });
