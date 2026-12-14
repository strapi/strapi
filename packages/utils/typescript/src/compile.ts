import { getConfigPath } from './utils/get-config-path';
import type { ConfigOptions } from './compilers/basic';

export const compile = async (
  srcDir: string,
  { configOptions = {} }: { configOptions?: ConfigOptions } = {}
): Promise<void> => {
  const configPath = getConfigPath(srcDir);

  // Loaded dynamically because the compilers need the optional `typescript` peer dependency
  const { basic } = await import('./compilers');

  basic.run(configPath as string, configOptions);
};
