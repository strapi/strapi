import { defineConfig, mergeConfig } from 'vitest/config';
import { unitPreset } from 'vitest-config/presets/unit';

export default mergeConfig(
  unitPreset,
  defineConfig({
    resolve: {
      alias: {
        // nexus loads the CommonJS build of graphql while source files would load its ESM build.
        // Resolve both to the CommonJS build so that schemas and types share one graphql instance,
        // as they do in the built plugin.
        graphql: require.resolve('graphql'),
      },
    },
    test: {
      root: __dirname,
    },
  })
);
