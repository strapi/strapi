import { createCommand } from 'commander';
import CLITable from 'cli-table3';
import chalk from 'chalk';
import { createStrapi, compileStrapi } from '@strapi/core';

import { runAction } from '../../utils/helpers';
import type { StrapiCommand } from '../../types';

interface MfaUserSummary {
  enabledAt: Date | null;
  graceUntil: Date | null;
  lockedAt: Date | null;
}

interface MfaService {
  isEnabled(): boolean;
  requiredForUsers(users: unknown[]): Promise<boolean[]>;
  summariseUsers(userIds: unknown[]): Promise<MfaUserSummary[]>;
}

const formatDate = (value: string | Date) => new Date(value).toISOString();

/** The same fields the admin panel's user list shows, from the same service calls. */
const formatMfaState = (summary: MfaUserSummary | undefined, required: boolean) => {
  if (summary?.lockedAt) {
    return chalk.red(`locked (${formatDate(summary.lockedAt)})`);
  }
  if (summary?.enabledAt) {
    return chalk.green('enrolled');
  }
  if (required) {
    return chalk.yellow(
      summary?.graceUntil ? `required (grace until ${formatDate(summary.graceUntil)})` : 'required'
    );
  }
  return '-';
};

/**
 * List admin users
 */
const action = async () => {
  const appContext = await compileStrapi();
  const app = await createStrapi(appContext).load();

  const mfa = app.service('admin::mfa') as MfaService;
  const showMfa = mfa.isEnabled();

  const list = await app.service('admin::user').findPage({
    select: [
      'id',
      'firstname',
      'lastname',
      'email',
      'isActive',
      'blocked',
      // Read for the 2FA column, never printed: the exemption check needs the password field
      ...(showMfa ? ['password'] : []),
    ],
    populate: ['roles'],
    pageSize: 100,
  });

  // Only with the feature on: with its future flag off the two-factor models do not exist
  const required = showMfa ? await mfa.requiredForUsers(list.results) : [];
  const summaries = showMfa
    ? await mfa.summariseUsers(list.results.map((user: { id: unknown }) => user.id))
    : [];

  const infoTable = new CLITable({
    head: [
      chalk.blue('ID'),
      chalk.blue('Email'),
      chalk.blue('First Name'),
      chalk.blue('Last Name'),
      chalk.blue('Active'),
      chalk.blue('Blocked'),
      chalk.blue('Roles'),
      ...(showMfa ? [chalk.blue('2FA')] : []),
    ],
  });

  list.results.forEach((user: any, index: number) => {
    const roles = user.roles.map((role: any) => role.name).join(', ');
    infoTable.push([
      user.id,
      user.email,
      user.firstname,
      user.lastname,
      user.isActive === true ? chalk.green('true') : chalk.red('false'),
      user.blocked === true ? chalk.red('true') : chalk.green('false'),
      roles.length > 0 ? roles : chalk.yellow('No roles assigned'),
      ...(showMfa ? [formatMfaState(summaries[index], required[index])] : []),
    ]);
  });

  console.log(infoTable.toString());

  await app.destroy();
};

/**
 * `$ strapi admin:list-users`
 */
const command: StrapiCommand = () => {
  return createCommand('admin:list-users')
    .alias('admin:list')
    .description('List all the admin users')
    .action(runAction('admin:list-users', action));
};

export { action, command };
