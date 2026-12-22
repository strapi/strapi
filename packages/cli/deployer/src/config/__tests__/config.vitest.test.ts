import { describe, expect, it, vi } from 'vitest';

import { Config, Raw } from '../config';

describe('Config', () => {
  it('reads a value from a parent layer', async () => {
    const global = new Config();
    const host = new Config(global);
    global.set('deploy_path', '/var/www');

    expect(await host.get('deploy_path')).toBe('/var/www');
  });

  it('lets a host layer override the global value', async () => {
    const global = new Config();
    const host = new Config(global);
    global.set('keep_releases', 10);
    host.set('keep_releases', 3);

    expect(await host.get('keep_releases')).toBe(3);
    expect(await global.get('keep_releases')).toBe(10);
  });

  it('throws for a missing option, and returns the default when one is given', async () => {
    const config = new Config();

    await expect(config.get('missing')).rejects.toThrow('Config option "missing" does not exist.');
    expect(await config.get('missing', 'fallback')).toBe('fallback');
    expect(await config.get('missing', undefined)).toBeUndefined();
  });

  it('parses {{name}} in strings and in arrays of strings', async () => {
    const config = new Config();
    config.set('deploy_path', '/srv/cms');
    config.set('current_path', '{{deploy_path}}/current');
    config.set('dirs', ['{{deploy_path}}/a', 'b']);

    expect(await config.get('current_path')).toBe('/srv/cms/current');
    expect(await config.get('dirs')).toEqual(['/srv/cms/a', 'b']);
    expect(await config.parse('cd {{ current_path }}')).toBe('cd /srv/cms/current');
  });

  it('runs a lazy value once per layer and stores the result on the layer that reads it', async () => {
    const global = new Config();
    const first = new Config(global);
    const second = new Config(global);
    const lazy = vi.fn(async () => 'computed');
    global.set('release_name', lazy);

    expect(await first.get('release_name')).toBe('computed');
    expect(await first.get('release_name')).toBe('computed');
    expect(await second.get('release_name')).toBe('computed');

    expect(lazy).toHaveBeenCalledTimes(2);
    expect(first.hasOwn('release_name')).toBe(true);
    expect(global.getRaw('release_name')).toBe(lazy);
  });

  it('runs a lazy value once when two reads happen at the same time', async () => {
    const config = new Config();
    const lazy = vi.fn(async () => 'value');
    config.set('slow', lazy);

    const [a, b] = await Promise.all([config.get('slow'), config.get('slow')]);

    expect([a, b]).toEqual(['value', 'value']);
    expect(lazy).toHaveBeenCalledTimes(1);
  });

  it('does not keep a failed lazy value, so the next read runs it again', async () => {
    const config = new Config();
    const lazy = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('ok');
    config.set('remote', lazy);

    await expect(config.get('remote')).rejects.toThrow('offline');
    expect(await config.get('remote')).toBe('ok');
  });

  it('returns a function wrapped in Raw without calling it', async () => {
    const config = new Config();
    const fn = () => 'not called';
    config.set('callback', new Raw(fn));

    expect(await config.get('callback')).toBe(fn);
  });

  it('merges arrays and objects with add()', async () => {
    const global = new Config();
    const host = new Config(global);
    global.set('shared_dirs', ['public/uploads']);
    global.set('env', { NODE_ENV: 'production' });

    await host.add('shared_dirs', ['.tmp']);
    await host.add('env', { PORT: '1337' });

    expect(await host.get('shared_dirs')).toEqual(['public/uploads', '.tmp']);
    expect(await host.get('env')).toEqual({ NODE_ENV: 'production', PORT: '1337' });
    expect(await global.get('shared_dirs')).toEqual(['public/uploads']);
  });

  it('merges into a lazy value with addSync() when the value is read', async () => {
    const config = new Config();
    config.set('writable_dirs', async () => ['a']);
    config.addSync('writable_dirs', ['b']);

    expect(await config.get('writable_dirs')).toEqual(['a', 'b']);
  });

  it('refuses to merge values of different kinds', async () => {
    const config = new Config();
    config.set('name', 'strapi');

    await expect(config.add('name', ['x'])).rejects.toThrow('can not be merged');
  });
});
