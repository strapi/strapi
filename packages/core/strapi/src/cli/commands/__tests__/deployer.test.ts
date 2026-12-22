import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Command } from 'commander';

import { version } from '../../../../package.json';
import { deployerCommands } from '../deployer';
import type { CLIContext } from '../../types';

/**
 * A project folder with a fake @strapi/deployer in its node_modules, or none.
 */
const makeProject = (deployerVersion?: string) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'strapi-deployer-loader-'));
  fs.writeFileSync(path.join(cwd, 'package.json'), '{ "name": "app" }');

  if (deployerVersion) {
    const dir = path.join(cwd, 'node_modules', '@strapi', 'deployer');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: '@strapi/deployer', version: deployerVersion, main: 'index.js' })
    );
    fs.writeFileSync(
      path.join(dir, 'index.js'),
      `exports.buildStrapiDeployerCommands = ({ command }) => { command.command('dep'); };`
    );
  }

  return cwd;
};

const createContext = (cwd: string) => {
  const logger = { warn: jest.fn(), error: jest.fn(), debug: jest.fn(), info: jest.fn() };
  // Only the logger methods the loader calls are needed.
  return { ctx: { cwd, logger } as unknown as CLIContext, logger };
};

describe('deployerCommands', () => {
  const projects: string[] = [];

  afterAll(() => {
    projects.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
  });

  test('adds nothing when the project does not have @strapi/deployer', async () => {
    const cwd = makeProject();
    projects.push(cwd);
    const command = new Command();

    await deployerCommands({ command, argv: [], ctx: createContext(cwd).ctx });

    expect(command.commands).toHaveLength(0);
  });

  test('warns and adds nothing when the major version differs', async () => {
    const cwd = makeProject('4.0.0');
    projects.push(cwd);
    const command = new Command();
    const { ctx, logger } = createContext(cwd);

    await deployerCommands({ command, argv: [], ctx });

    expect(command.commands).toHaveLength(0);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('does not match'));
  });

  test('adds the deployer commands when the project has a matching @strapi/deployer', async () => {
    const cwd = makeProject(version);
    projects.push(cwd);
    const command = new Command();

    await deployerCommands({ command, argv: [], ctx: createContext(cwd).ctx });

    expect(command.commands.map((item) => item.name())).toEqual(['dep']);
  });
});
