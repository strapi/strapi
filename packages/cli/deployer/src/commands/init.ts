import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { Command } from 'commander';
import YAML from 'yaml';

import { ask, askChoice } from '../api';
import { getDeployer } from '../deployer';
import { findDeployFile } from '../loader/load';
import { addBaseOptions, applyOutputOptions, handleErrors, type CommonOptions } from './options';

export type InitFormat = 'ts' | 'js' | 'yaml';

export interface InitAnswers {
  format: InitFormat;
  repository: string;
  hostname: string;
  remoteUser: string;
  deployPath: string;
  restartCommand: string;
}

const quote = (value: string) => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/**
 * The content of a new deploy file.
 */
export const renderDeployFile = (answers: InitAnswers): string => {
  if (answers.format === 'yaml') {
    return YAML.stringify({
      config: {
        repository: answers.repository,
        keep_releases: 5,
        restart_command: answers.restartCommand,
      },
      hosts: {
        [answers.hostname]: {
          remote_user: answers.remoteUser,
          deploy_path: answers.deployPath,
          labels: { stage: 'production' },
        },
      },
    });
  }

  return `import { host, set } from '@strapi/deployer';

set('repository', ${quote(answers.repository)});
set('keep_releases', 5);

// Restarts Strapi after each release, for example with PM2 or systemd.
set('restart_command', ${quote(answers.restartCommand)});

host(${quote(answers.hostname)})
  .setRemoteUser(${quote(answers.remoteUser)})
  .setDeployPath(${quote(answers.deployPath)})
  .setLabels({ stage: 'production' });
`;
};

const readGitRemote = (cwd: string) => {
  try {
    return execFileSync('git', ['config', '--get', 'remote.origin.url'], {
      cwd,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
  } catch {
    return '';
  }
};

const readProjectName = (cwd: string) => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')) as {
      name?: string;
    };
    return (pkg.name ?? path.basename(cwd)).replace(/^@[^/]+\//, '');
  } catch {
    return path.basename(cwd);
  }
};

interface InitOptions extends CommonOptions {
  format?: string;
  repository?: string;
  host?: string;
  remoteUser?: string;
  deployPath?: string;
  restartCommand?: string;
  force?: boolean;
  interaction?: boolean;
}

const formatFromExtension = (file: string): InitFormat | undefined => {
  const extension = path.extname(file).toLowerCase();
  if (extension === '.yaml' || extension === '.yml') return 'yaml';
  if (extension === '.ts') return 'ts';
  if (['.js', '.cjs', '.mjs'].includes(extension)) return 'js';
  return undefined;
};

/**
 * `strapi dep init`: writes a deploy file, or the file given with -f.
 */
export const createInitCommand = (cwd: string) => {
  const command = new Command('init')
    .description('Creates a deploy file (deploy.ts, deploy.js or deploy.yaml)')
    .option('--format <format>', 'ts, js or yaml')
    .option('--repository <url>', 'Git URL of the project')
    .option('--host <hostname>', 'Server hostname')
    .option('--remote-user <user>', 'SSH user on the server')
    .option('--deploy-path <path>', 'Directory on the server')
    .option('--restart-command <command>', 'Command that restarts Strapi')
    .option('--force', 'Overwrite an existing deploy file');

  return addBaseOptions(command).action(
    handleErrors(getDeployer, async (options: InitOptions) => {
      const deployer = getDeployer();
      applyOutputOptions(deployer, options);

      // With -f, init writes that file, and its extension gives the format.
      const chosenFile = options.file ? path.resolve(cwd, options.file) : undefined;
      let existing: string | undefined;
      if (!chosenFile) {
        existing = findDeployFile(cwd);
      } else if (fs.existsSync(chosenFile)) {
        existing = chosenFile;
      }
      if (existing && !options.force) {
        throw new Error(`${path.basename(existing)} already exists. Use --force to overwrite it.`);
      }

      const name = readProjectName(cwd);
      const format = (options.format ??
        (chosenFile ? formatFromExtension(chosenFile) : undefined) ??
        (await askChoice('Deploy file format', ['ts', 'js', 'yaml'], 'ts'))) as string;

      if (!['ts', 'js', 'yaml'].includes(format)) {
        throw new Error(`Unknown format "${format}": use ts, js or yaml.`);
      }

      const answers: InitAnswers = {
        format: format as InitFormat,
        repository: options.repository ?? (await ask('Git repository URL', readGitRemote(cwd))),
        hostname: options.host ?? (await ask('Server hostname', 'cms.example.com')),
        remoteUser: options.remoteUser ?? (await ask('SSH user', 'deploy')),
        deployPath: options.deployPath ?? (await ask('Deploy path on the server', `~/${name}`)),
        restartCommand:
          options.restartCommand ??
          (await ask('Command that restarts Strapi', `pm2 reload ${name}`)),
      };

      const file =
        chosenFile ?? path.join(cwd, format === 'yaml' ? 'deploy.yaml' : `deploy.${format}`);
      if (existing && existing !== file) {
        // The other file would still win the lookup, so refuse instead of deleting it.
        throw new Error(
          `${path.basename(existing)} exists and is read before ${path.basename(file)}. Remove it first.`
        );
      }
      fs.writeFileSync(file, renderDeployFile(answers));

      deployer.output.line(`Created ${path.basename(file)}.`);
      deployer.output.line(
        'Next: put your production .env in <deploy_path>/shared/.env on the server, then run "strapi dep deploy".'
      );
    })
  );
};
