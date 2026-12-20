import { describe, expect, it } from 'vitest';

import { Config } from '../../config/config';
import { Host } from '../host';
import { matchesSelector, selectHosts } from '../selector';

const makeHosts = () => {
  const global = new Config();
  const prod1 = new Host('prod1', global).setLabels({ stage: 'production', role: 'web' });
  const prod2 = new Host('prod2', global).setLabels({ stage: 'production', role: 'worker' });
  const beta = new Host('beta', global).setLabels({ stage: 'beta', role: 'web' });
  return { all: [prod1, prod2, beta], prod1, prod2, beta };
};

describe('selectors', () => {
  it('matches a label', () => {
    const { all, prod1, prod2 } = makeHosts();
    expect(selectHosts(all, 'stage=production')).toEqual([prod1, prod2]);
  });

  it('matches all labels joined with &', () => {
    const { all, prod1 } = makeHosts();
    expect(selectHosts(all, 'stage=production&role=web')).toEqual([prod1]);
  });

  it('allows spaces around & and =', () => {
    const { all, prod1 } = makeHosts();
    expect(selectHosts(all, 'stage=production & role=web')).toEqual([prod1]);
    expect(selectHosts(all, 'stage = production &role= web')).toEqual([prod1]);
    expect(selectHosts(all, 'stage != production').map((host) => host.alias)).toEqual(['beta']);
  });

  it('refuses a selector with an empty condition, which would match every host', () => {
    const { all } = makeHosts();
    expect(() => selectHosts(all, 'stage=production &')).toThrow('empty condition');
    expect(() => selectHosts(all, 'stage=production&&role=web')).toThrow('empty condition');
  });

  it('matches any of several selectors', () => {
    const { all, prod2, beta } = makeHosts();
    expect(selectHosts(all, ['role=worker', 'stage=beta'])).toEqual([prod2, beta]);
    expect(selectHosts(all, 'role=worker stage=beta')).toEqual([prod2, beta]);
  });

  it('matches a negated label', () => {
    const { all, beta } = makeHosts();
    expect(selectHosts(all, 'stage!=production')).toEqual([beta]);
  });

  it('matches an alias written without =', () => {
    const { all, beta } = makeHosts();
    expect(selectHosts(all, 'beta')).toEqual([beta]);
  });

  it('matches every host with all', () => {
    const { all } = makeHosts();
    expect(selectHosts(all, 'all')).toEqual(all);
  });

  it('matches nothing with an empty selector', () => {
    const { prod1 } = makeHosts();
    expect(matchesSelector(prod1, '')).toBe(false);
  });
});
