import type { Model } from '../types';

/**
 * Shared test fixtures for visitor tests (validate and sanitize)
 * These models are used across multiple visitor test files to avoid duplication.
 * `satisfies Model` ensures fixtures stay in sync with the Model type (regression guard).
 */
export const adminUserModel = {
  uid: 'admin::user',
  modelType: 'contentType' as const,
  kind: 'collectionType' as const,
  info: { singularName: 'user', pluralName: 'users', displayName: 'User' },
  options: {},
  attributes: {
    id: { type: 'integer' },
    firstname: { type: 'string' },
    lastname: { type: 'string' },
    email: { type: 'email', private: true },
    password: { type: 'password', private: true },
    resetPasswordToken: { type: 'string', private: true },
    registrationToken: { type: 'string', private: true },
    isActive: { type: 'boolean', private: true },
    blocked: { type: 'boolean', private: true },
  },
} satisfies Model;

export const articleModel = {
  uid: 'api::article.article',
  modelType: 'contentType' as const,
  kind: 'collectionType' as const,
  info: { singularName: 'article', pluralName: 'articles', displayName: 'Article' },
  options: {},
  attributes: {
    id: { type: 'integer' },
    title: { type: 'string' },
    createdBy: { type: 'relation', relation: 'oneToOne', target: 'admin::user' },
    updatedBy: { type: 'relation', relation: 'oneToOne', target: 'admin::user' },
  },
} satisfies Model;

export const codeComponentModel = {
  uid: 'shared.code',
  modelType: 'component' as const,
  info: { singularName: 'code', pluralName: 'codes', displayName: 'Code' },
  options: {},
  attributes: {
    label: { type: 'string' },
    systemCode: { type: 'string', writable: false },
  },
} satisfies Model;

export const metadataComponentModel = {
  uid: 'shared.metadata',
  modelType: 'component' as const,
  info: { singularName: 'metadata', pluralName: 'metadatas', displayName: 'Metadata' },
  options: {},
  attributes: {
    publicNote: { type: 'string' },
    systemCode: { type: 'string', writable: false },
    code: { type: 'component', component: 'shared.code', repeatable: false },
  },
} satisfies Model;

/**
 * Content type with components and a dynamic zone whose components have `writable: false` attributes
 */
export const pageModel = {
  uid: 'api::page.page',
  modelType: 'contentType' as const,
  kind: 'collectionType' as const,
  info: { singularName: 'page', pluralName: 'pages', displayName: 'Page' },
  options: {},
  attributes: {
    title: { type: 'string' },
    parentSystemCode: { type: 'string', writable: false },
    metadata: { type: 'component', component: 'shared.metadata', repeatable: false },
    codes: { type: 'component', component: 'shared.code', repeatable: true },
    blocks: { type: 'dynamiczone', components: ['shared.metadata', 'shared.code'] },
  },
} satisfies Model;

export const models: Record<string, any> = {
  'admin::user': adminUserModel,
  'api::article.article': articleModel,
  'api::page.page': pageModel,
  'shared.code': codeComponentModel,
  'shared.metadata': metadataComponentModel,
};

export const getModel = (uid: string) => models[uid];
