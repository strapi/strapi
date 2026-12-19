import { beforeEach, describe, expect, it } from 'vitest';

import { getDeployer, resetDeployer } from '../../deployer';
import { Localhost } from '../../host/host';
import { loadYaml } from '../yaml';

const load = (content: string, imports: string[] = []) =>
  loadYaml(content, 'deploy.yaml', (name) => imports.push(name));

describe('deploy.yaml', () => {
  beforeEach(() => {
    resetDeployer();
  });

  it('maps import, config, hosts, tasks and hooks to the deployer', async () => {
    const imports: string[] = [];
    load(
      `
import:
  - deploy/tasks.yaml
config:
  repository: git@github.com:acme/cms.git
  keep_releases: 3
hosts:
  prod.example.com:
    remote_user: deploy
    deploy_path: ~/cms
    labels:
      stage: production
  local:
    local: true
    deploy_path: /tmp/cms
tasks:
  build:
    - desc: Builds the app
    - cd: '{{release_path}}'
    - run: npm run build
      timeout: 600
  release:
    - build
    - notify
  notify:
    - once: true
    - run_locally: echo done
  deploy:
    - release
after:
  deploy: notify
fail:
  deploy: notify
`,
      imports
    );

    const deployer = getDeployer();

    expect(imports).toEqual(['deploy/tasks.yaml']);
    expect(await deployer.config.get('repository')).toBe('git@github.com:acme/cms.git');
    expect(await deployer.config.get('keep_releases')).toBe(3);

    const prod = deployer.getHost('prod.example.com');
    expect(await prod.get('remote_user')).toBe('deploy');
    expect(prod.getLabels()).toEqual({ stage: 'production', alias: 'prod.example.com' });
    expect(deployer.getHost('local')).toBeInstanceOf(Localhost);

    expect(deployer.getTask('build').description).toBe('Builds the app');
    expect(deployer.getTask('release').group).toEqual(['build', 'notify']);
    expect(deployer.getTask('notify').isOnce).toBe(true);
    expect(deployer.fail.get('deploy')).toBe('notify');
  });

  it('rejects unknown top-level keys', () => {
    expect(() => load('stages: {}')).toThrow('unknown top-level keys: stages');
  });

  it('rejects a step with two actions', () => {
    expect(() =>
      load(`
tasks:
  broken:
    - run: a
      cd: b
`)
    ).toThrow('more than one action: cd, run');
  });

  it('rejects unknown step keys', () => {
    expect(() =>
      load(`
tasks:
  broken:
    - shell: ls
`)
    ).toThrow('unknown keys: shell');
  });
});
