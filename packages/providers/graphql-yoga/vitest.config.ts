import { defineConfig, mergeConfig } from 'vitest/config';
import { unitPreset } from 'vitest-config/presets/unit';

export default mergeConfig(
  unitPreset,
  defineConfig({
    resolve: {
      alias: {
        graphql: require.resolve('graphql'),
      },
    },
    test: {
      root: __dirname,
    },
  })
);
