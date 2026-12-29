import { getService } from './utils';
import { settlePendingEmailChangedNotices } from './utils/email-changed-notice';

export default async () => {
  // Two-factor and email change notices started by requests are not awaited on the request path.
  // Let them finish while the logger and database they use are still available.
  await Promise.all([getService('mfa').settlePendingNotices(), settlePendingEmailChangedNotices()]);

  const { conditionProvider, actionProvider } = getService('permission');

  await conditionProvider.clear();
  await actionProvider.clear();
};
