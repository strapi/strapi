/**
 * A seed plan: what to create, as plain JSON. The test plugin applies it in this order
 * (tests-next/shared/test-plugin/lib/seed.js), so later steps can use what earlier ones created.
 *
 * Media and entries can have a `ref`, a name unique in the plan. Entry data points to them with
 * `{ $ref: '<name>' }` (`SeedRef`): a media ref becomes the file id, an entry ref its documentId.
 * An entry can only point to media and to the entries before it.
 */
export interface SeedPlan {
  /** i18n locales. `isDefault` makes the locale the default one. */
  locales?: Array<{ code: string; name?: string; isDefault?: boolean }>;
  /** Admin roles, with their permissions (`subject` is a content type uid). */
  adminRoles?: Array<{
    name: string;
    code?: string;
    description?: string;
    permissions?: AdminPermission[];
  }>;
  /** Admin users. `roles` are role codes: `strapi-super-admin`, `strapi-editor`, `strapi-author`… */
  adminUsers?: Array<{
    email: string;
    password: string;
    firstname: string;
    lastname: string;
    roles: string[];
  }>;
  /** Users & Permissions end users. `role` is a role type, `authenticated` by default. */
  users?: Array<{
    username: string;
    email: string;
    password: string;
    role?: string;
    confirmed?: boolean;
  }>;
  /** Files uploaded to the Media Library. `file` is an absolute path on this machine. */
  media?: Array<{
    file: string;
    name?: string;
    alternativeText?: string;
    caption?: string;
    ref?: string;
  }>;
  /**
   * Review workflows (EE: the seed fails on an instance without review-workflows). A workflow the
   * instance has, by name (`Default`, which an EE app creates on its first boot), gets the content
   * types of the plan; its entries move to its first stage. Another name creates a workflow, with
   * its stages. Seeded before entries: new entries start at the first stage.
   */
  reviewWorkflows?: Array<{
    name: string;
    /**
     * Content type uids. Replaces the workflow's own: a content type has one workflow. Required for
     * a workflow that exists (`[]` unassigns them all).
     */
    contentTypes?: string[];
    /** Only to create a workflow. `color` is a hex color (`#4945FF`). */
    stages?: Array<{ name: string; color?: string }>;
    /** Only to create a workflow: the name of the stage an entry must reach to be published. */
    stageRequiredToPublish?: string;
  }>;
  /**
   * Documents, created through the Document Service. The content type must be scaffolded.
   * Relations and media fields take `{ $ref }`: `{ authors: [{ $ref: 'ted' }], profile: { $ref:
   * 'ted-photo' } }`.
   */
  entries?: Array<{
    uid: string;
    data: Record<string, unknown>;
    locale?: string;
    status?: 'draft' | 'published';
    ref?: string;
  }>;
  /**
   * API tokens. `content-api` tokens are `full-access`, `read-only` or `custom` (with content API
   * actions). `admin` tokens belong to an admin user (`owner`, by email) and get admin permissions
   * within that user's own: Strapi rejects a token that asks for more, and the seed fails.
   */
  apiTokens?: Array<
    | {
        kind?: 'content-api';
        name: string;
        description?: string;
        type?: 'full-access' | 'read-only' | 'custom';
        permissions?: string[];
      }
    | {
        kind: 'admin';
        name: string;
        description?: string;
        owner: string;
        permissions?: AdminPermission[];
      }
  >;
}

/** In entry data: the id of the media, or the documentId of the entry, with this `ref`. */
export interface SeedRef {
  $ref: string;
}

export interface AdminPermission {
  action: string;
  subject?: string | null;
  properties?: Record<string, unknown>;
  conditions?: string[];
}

/** What a seed created. */
export interface SeedResult {
  locales: Array<{ id: number; code: string }>;
  adminRoles: Array<{ id: number; name: string; code: string }>;
  adminUsers: Array<{ id: number; email: string }>;
  users: Array<{ id: number; email: string }>;
  media: Array<{ id: number; name: string; url: string; ref?: string }>;
  reviewWorkflows: Array<{ id: number; name: string; stages: Array<{ id: number; name: string }> }>;
  entries: Array<{ uid: string; id: number; documentId: string; locale?: string; ref?: string }>;
  apiTokens: Array<{ id: number; name: string; kind: 'content-api' | 'admin'; accessKey: string }>;
}
