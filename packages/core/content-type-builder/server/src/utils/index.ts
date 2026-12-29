import type { Core } from '@strapi/types';

import type * as components from '../services/components';
import type * as builder from '../services/builder';
import type * as contentTypes from '../services/content-types';
import type * as componentCategories from '../services/component-categories';
import type * as apiHandler from '../services/api-handler';
import type * as schema from '../services/schema';
import type { createContentStructureService } from '../services/content-structure';
import type { Services } from '../types';

type S = {
  'content-types': typeof contentTypes;
  components: typeof components;
  'component-categories': typeof componentCategories;
  builder: typeof builder;
  'api-handler': typeof apiHandler;
  schema: typeof schema;
  'content-structure': typeof createContentStructureService;
};

/** With strict types, the registered contracts. Without, as on develop. */
type ServiceOf<T extends keyof S> = Core.IsStrict extends true
  ? Services[T]
  : S[T] extends (...args: any[]) => any
    ? ReturnType<S[T]>
    : S[T];

export function getService<T extends keyof S>(name: T): ServiceOf<T> {
  return strapi.plugin('content-type-builder').service<ServiceOf<T>>(name);
}
