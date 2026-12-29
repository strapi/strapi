import { createCommand } from 'commander';
import { createBundlerOption } from '../bundler-option';

const parse = (...args: string[]) => {
  const command = createCommand('build')
    .exitOverride()
    .configureOutput({ writeErr() {} })
    .addOption(createBundlerOption());

  return command.parse(args, { from: 'user' });
};

describe('--bundler', () => {
  test('accepts vite, which existing scripts can pass', () => {
    expect(() => parse('--bundler', 'vite')).not.toThrow();
    expect(() => parse('--bundler=vite')).not.toThrow();
    expect(() => parse()).not.toThrow();
  });

  test('fails for webpack', () => {
    expect(() => parse('--bundler', 'webpack')).toThrow(/always built with Vite/);
  });

  test('is not in the help', () => {
    expect(parse().helpInformation()).not.toContain('bundler');
  });
});
