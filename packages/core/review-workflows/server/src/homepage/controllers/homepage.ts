import type { Core } from '@strapi/types';
import type { GetRecentlyAssignedDocuments } from '../../../../shared/contracts/homepage';

const createHomepageController = (() => {
  // The controller only exists with the `review-workflows` feature, where the service is defined:
  // license-gated contract, narrowed as `getService` does.
  const homepageService = strapi.plugin('review-workflows').service('homepage') as NonNullable<
    Core.ServiceFor<'plugin::review-workflows.homepage'>
  >;

  return {
    async getRecentlyAssignedDocuments(): Promise<GetRecentlyAssignedDocuments.Response> {
      return { data: await homepageService.getRecentlyAssignedDocuments() };
    },
  } satisfies Core.Controller;
}) satisfies Core.ControllerFactory<'plugin::review-workflows.homepage'>;

export { createHomepageController };
