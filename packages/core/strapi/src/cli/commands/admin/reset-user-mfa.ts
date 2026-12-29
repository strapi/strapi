import _ from 'lodash';
import type { DistinctQuestion } from 'inquirer';
import { createCommand } from 'commander';
import { createStrapi, compileStrapi } from '@strapi/core';

import type { StrapiCommand } from '../../types';
import { runAction } from '../../utils/helpers';
import { getInquirer } from '../../utils/get-inquirer';

interface CmdOptions {
  email?: string;
}

interface Answers {
  email: string;
  confirm: boolean;
}

/** `admin::mfa` is registered as a factory, so it is resolved through `app.service`. */
interface MfaService {
  // The same method the route calls, so the CLI and the panel cannot drift apart.
  resetUser(userId: string, actor?: { byUserId?: string; via?: 'cli' }): Promise<void>;
  settlePendingNotices(options?: { timeoutMs?: number }): Promise<void>;
}

const promptQuestions: ReadonlyArray<DistinctQuestion<Answers>> = [
  { type: 'input', name: 'email', message: 'User email?' },
  {
    type: 'confirm',
    name: 'confirm',
    message: "Do you really want to reset this user's two-factor authentication?",
  },
];

async function resetMfa({ email }: CmdOptions) {
  const appContext = await compileStrapi();
  const app = await createStrapi(appContext).load();

  // Commands are registered before the configuration can be read, so the flag is checked here,
  // before any two-factor model is touched
  if (!app.features.future.isEnabled('unstableAdminMfa')) {
    console.error('Two-factor authentication is not enabled (future flag `unstableAdminMfa`).');
    process.exit(1);
    return;
  }

  const user = await app.admin!.services.user.findOneByEmail(email?.trim());

  if (!user) {
    console.error(`No admin user found for ${email}`);
    process.exit(1);
  }

  const mfa = app.service('admin::mfa') as MfaService;

  await mfa.resetUser(String(user.id), { via: 'cli' });
  // The notice email is sent in the background; wait for it, since `process.exit(0)` below would
  // otherwise tear the process down mid-send.
  await mfa.settlePendingNotices();

  console.log(`Two-factor authentication reset for ${user.email}. All sessions were invalidated.`);
  process.exit(0);
}

const action = async (cmdOptions: CmdOptions = {}) => {
  const { email } = cmdOptions;

  if (_.isEmpty(email) && process.stdin.isTTY) {
    const inquirer = await getInquirer();
    const inquiry = await inquirer.prompt(promptQuestions);

    if (!inquiry.confirm) {
      process.exit(0);
    }

    return resetMfa(inquiry);
  }

  if (_.isEmpty(email)) {
    console.error('Missing required option `email`');
    process.exit(1);
  }

  return resetMfa({ email });
};

/**
 * `$ strapi admin:reset-user-mfa`
 */
const command: StrapiCommand = () => {
  return createCommand('admin:reset-user-mfa')
    .alias('admin:reset-mfa')
    .description(
      "Reset an admin user's two-factor authentication (does not unlock an enforcement lock; see admin:unlock-user-mfa)"
    )
    .option('-e, --email <email>', 'The user email')
    .action(runAction('admin:reset-user-mfa', action));
};

export { action, command };
