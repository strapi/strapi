import * as compilers from './compilers';
import { getConfigPath } from './utils/get-config-path';
import type { ConfigOptions } from './compilers/basic';

export const compile = async (
  srcDir: string,
  { configOptions = {} }: { configOptions?: ConfigOptions } = {}
): Promise<void> => {
  const configPath = getConfigPath(srcDir);

  compilers.basic.run(configPath as string, configOptions);
};

/**
 * A compiler for a process that compiles the same project many times, like `strapi develop`.
 * Each compile reuses what the previous one parsed: only the files that changed are read again.
 */
export const createCompiler = () => {
  const state = compilers.basic.createState();

  return {
    async compile(
      srcDir: string,
      { configOptions = {} }: { configOptions?: ConfigOptions } = {}
    ): Promise<void> {
      const configPath = getConfigPath(srcDir);

      compilers.basic.run(configPath as string, configOptions, state);
    },
  };
};
