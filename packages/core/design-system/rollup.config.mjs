import { baseConfig } from '../../../rollup.utils.mjs';

export default baseConfig({
  input: {
    index: './src/index.ts',
    'next/index': './src/next/index.ts',
    'next/lint': './src/next/lint.ts',
  },
  rootDir: './src',
  outDir: './dist',
});
