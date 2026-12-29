import type { Core } from '@strapi/types';
import { getService } from '../utils';
import type { ProviderRegistry } from './passport/provider-registry';

// Without strict types, `any` as on develop
const getSSOProvidersList = async (): Promise<Core.IsStrict extends true ? string[] : any> => {
  // Without strict types, the registry is typed as a plain map
  const { providerRegistry } = strapi.service('admin::passport') as {
    providerRegistry: ProviderRegistry;
  };

  return providerRegistry.getAll().map(({ uid }: { uid: string }) => uid);
};

const sendUpdateProjectInformation = async (strapi: Core.Strapi) => {
  let groupProperties = {};

  const numberOfActiveAdminUsers = await getService('user').count({ isActive: true });
  const numberOfAdminUsers = await getService('user').count();

  if (strapi.ee.features.isEnabled('sso')) {
    const SSOProviders = await getSSOProvidersList();

    groupProperties = {
      ...groupProperties,
      SSOProviders,
      isSSOConfigured: SSOProviders.length !== 0,
    };
  }

  if (strapi.ee.features.isEnabled('cms-content-releases')) {
    const numberOfContentReleases = await strapi
      .db!.query('plugin::content-releases.release')
      .count();

    const numberOfPublishedContentReleases = await strapi
      .db!.query('plugin::content-releases.release')
      .count({
        filters: { releasedAt: { $notNull: true } },
      });

    groupProperties = {
      ...groupProperties,
      numberOfContentReleases,
      numberOfPublishedContentReleases,
    };
  }

  groupProperties = { ...groupProperties, numberOfActiveAdminUsers, numberOfAdminUsers };

  strapi.telemetry.send('didUpdateProjectInformation', {
    groupProperties,
  });
};

const startCron = (strapi: Core.Strapi) => {
  strapi.cron.add({
    sendProjectInformation: {
      task: () => sendUpdateProjectInformation(strapi),
      options: '0 0 0 * * *',
    },
  });
};

export default { startCron, getSSOProvidersList, sendUpdateProjectInformation };
