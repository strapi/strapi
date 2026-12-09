import type { Core } from '@strapi/types';

import type { SettingsService } from '../services/settings';
import type { ReleaseService } from '../services/release';
import type { ReleaseActionService } from '../services/release-action';
import type { Services } from '../types';

export * from './action-filters';
export * from './entries';
export * from './publish-order';
export * from './publishability';
export * from './release-status';
export * from './transactions';

type DevelopServices = {
  release: ReleaseService;
  'release-validation': any;
  scheduling: any;
  'release-action': ReleaseActionService;
  'event-manager': any;
  settings: SettingsService;
};

/** With strict types, the registered contracts. Without, as on develop. */
type GetService = Core.IsStrict extends true
  ? <TName extends keyof Services>(name: TName, options: { strapi: Core.Strapi }) => Services[TName]
  : <TName extends keyof DevelopServices>(
      name: TName,
      options: { strapi: Core.Strapi }
    ) => DevelopServices[TName];

export const getService: GetService = (name: string, { strapi }: { strapi: Core.Strapi }) => {
  return strapi.plugin('content-releases').service<any>(name);
};
