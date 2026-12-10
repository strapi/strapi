import { getService } from './utils';

export default async () => {
  // Two-factor notices started by requests are not awaited on the request path. Let them finish
  // while the logger and database they use are still available.
  await getService('mfa').settlePendingNotices();

  const { conditionProvider, actionProvider } = getService('permission');

  await conditionProvider.clear();
  await actionProvider.clear();
};
