import { defineConfig } from 'vitest/config';

/**
 * Unit tests of the shared foundation: no app is generated and no server starts. Same
 * conventions as the repo's unit preset (vitest-config): explicit imports from 'vitest', node
 * environment. The root config lists this file in its projects, so `bun run test:unit:vitest`
 * runs them; `bun run nx run @strapi/tests-shared:test:unit:vitest` runs them alone.
 */
export default defineConfig({
  test: {
    root: __dirname,
    include: ['src/**/__tests__/**/*.test.ts'],
    environment: 'node',
    globals: false,
    watch: false,
  },
});
