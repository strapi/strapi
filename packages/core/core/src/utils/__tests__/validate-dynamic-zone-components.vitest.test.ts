import { describe, it, expect } from 'vitest';
import type { Struct, UID } from '@strapi/types';
import { validateDynamicZoneComponents } from '../validate-dynamic-zone-components';

const component = (uid: UID.Component, attributes: Record<string, unknown> = {}) =>
  ({ uid, modelType: 'component', attributes }) as unknown as Struct.ComponentSchema;

const contentType = (uid: UID.ContentType, attributes: Record<string, unknown>) =>
  ({ uid, modelType: 'contentType', attributes }) as unknown as Struct.ContentTypeSchema;

const components = {
  'shared.inner': component('shared.inner'),
  'shared.dzonly': component('shared.dzonly'),
};

describe('validateDynamicZoneComponents', () => {
  it('does not throw when every dynamic zone component exists', () => {
    const schemas = [
      contentType('api::article.article', {
        title: { type: 'string' },
        blocks: { type: 'dynamiczone', components: ['shared.inner', 'shared.dzonly'] },
      }),
      ...Object.values(components),
    ];

    expect(() => validateDynamicZoneComponents(schemas, components)).not.toThrow();
  });

  it('throws when a content type dynamic zone references an unknown component', () => {
    const schemas = [
      contentType('api::article.article', {
        blocks: { type: 'dynamiczone', components: ['shared.inner', 'shared.missing'] },
      }),
    ];

    expect(() => validateDynamicZoneComponents(schemas, components)).toThrow(
      'Dynamic zone attribute "blocks" of "api::article.article" references an unknown component: "shared.missing"'
    );
  });

  it('throws when a component dynamic zone references an unknown component', () => {
    const schemas = [
      component('shared.outer', {
        blocks: { type: 'dynamiczone', components: ['shared.missing'] },
      }),
    ];

    expect(() => validateDynamicZoneComponents(schemas, components)).toThrow(
      'Dynamic zone attribute "blocks" of "shared.outer" references an unknown component: "shared.missing"'
    );
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['a string', 'shared.inner'],
    ['an object', { 'shared.inner': true }],
  ])('throws when a dynamic zone components value is %s', (_label, value) => {
    const schemas = [
      contentType('api::article.article', {
        blocks: { type: 'dynamiczone', components: value },
      }),
    ];

    expect(() => validateDynamicZoneComponents(schemas, components)).toThrow(
      'Dynamic zone attribute "blocks" of "api::article.article" must list its components in an array'
    );
  });

  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])(
    'throws when a dynamic zone references the prototype key "%s"',
    (componentUID) => {
      const schemas = [
        contentType('api::article.article', {
          blocks: { type: 'dynamiczone', components: [componentUID] },
        }),
      ];

      expect(() => validateDynamicZoneComponents(schemas, components)).toThrow(
        `Dynamic zone attribute "blocks" of "api::article.article" references an unknown component: "${componentUID}"`
      );
    }
  );
});
