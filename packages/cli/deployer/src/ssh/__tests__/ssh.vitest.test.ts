import { describe, expect, it } from 'vitest';

import { Config } from '../../config/config';
import { Host, Localhost } from '../../host/host';
import { buildRemoteCommand, buildRsyncArguments, buildSshArguments, getShell } from '../ssh';

const makeHost = () => new Host('prod', new Config()).setHostname('cms.example.com');

describe('ssh arguments', () => {
  it('uses ControlMaster multiplexing by default', async () => {
    const host = makeHost().setSshMultiplexing(true);

    expect(await buildSshArguments(host)).toEqual([
      '-o',
      'ControlMaster=auto',
      '-o',
      'ControlPersist=60',
      '-o',
      'ControlPath=~/.ssh/%C',
    ]);
  });

  it('adds port, config file, identity file, agent forwarding and extra arguments', async () => {
    const host = makeHost()
      .setSshMultiplexing(false)
      .setPort(2222)
      .setConfigFile('~/.ssh/config')
      .setIdentityFile('~/.ssh/deploy')
      .setForwardAgent(true)
      .addSshOption('StrictHostKeyChecking', 'no');

    expect(await buildSshArguments(host)).toEqual([
      '-p',
      '2222',
      '-F',
      '~/.ssh/config',
      '-i',
      '~/.ssh/deploy',
      '-A',
      '-o',
      'StrictHostKeyChecking=no',
    ]);
  });

  it('connects as the remote user and pipes commands to a login shell', async () => {
    const host = makeHost().setSshMultiplexing(false).setRemoteUser('deploy');

    expect(await buildRemoteCommand(host)).toEqual(['deploy@cms.example.com', 'bash', '-ls']);
  });

  it('builds rsync arguments with the same ssh options', async () => {
    const host = makeHost().setSshMultiplexing(false).setPort(2222).setRemoteUser('deploy');

    expect(
      await buildRsyncArguments(host, '/tmp/build/', '~/cms/release/', 'upload', {
        options: ['--exclude=/node_modules'],
      })
    ).toEqual([
      '-azP',
      '--exclude=/node_modules',
      '-e',
      'ssh -p 2222',
      '/tmp/build/',
      'deploy@cms.example.com:~/cms/release/',
    ]);
  });

  it('runs rsync without ssh for localhost', async () => {
    const host = new Localhost('local', new Config());

    expect(await buildRsyncArguments(host, 'a/', 'b/', 'upload')).toEqual(['-azP', 'a/', 'b/']);
  });
});

describe('become', () => {
  it('runs the shell through sudo as another user', async () => {
    const host = makeHost().setRemoteUser('root').setBecome('deployer');

    expect(await getShell(host)).toEqual(['sudo', '-H', '-u', 'deployer', 'bash', '-ls']);
  });

  it('does nothing when the user is already the remote user', async () => {
    const host = makeHost().setRemoteUser('deployer').setBecome('deployer');

    expect(await getShell(host)).toEqual(['bash', '-ls']);
  });
});
