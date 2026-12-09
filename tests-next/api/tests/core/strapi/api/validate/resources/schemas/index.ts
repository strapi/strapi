import type { ComponentDefinition, ContentTypeDefinition } from '@strapi/tests-shared';
import type { UID } from '@strapi/types';

import { article } from './article';
import { componentA } from './component-a';
import { componentB } from './component-b';
import { componentNested } from './component-nested';
import { document } from './document';
import { relation } from './relation';

export const schemas: {
  'content-types': Record<UID.ContentType, ContentTypeDefinition>;
  components: Record<UID.Component, ComponentDefinition>;
} = {
  'content-types': {
    'api::relation.relation': relation,
    'api::document.document': document,
    'api::article.article': article,
  },
  components: {
    'default.component-nested': componentNested,
    'default.component-a': componentA,
    'default.component-b': componentB,
  },
};
