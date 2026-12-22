// POC: build this plugin's admin in Vite library mode, with the modules the admin shares left
// external, so the admin can load it at runtime with import() instead of bundling it.
//   yarn vite build -c vite.runtime.config.mjs
// Output: dist/runtime-admin/index.mjs (+ chunks for the lazy input and the translations)
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// What the admin must provide at runtime (see SHARED_MODULES in @strapi/strapi's vite config)
const SHARED = [
  'react',
  'react-dom',
  'react-router-dom',
  'styled-components',
  'react-intl',
  /^react\//,
  /^react-dom\//,
  /^@strapi\//,
];

export default defineConfig({
  plugins: [react()],
  // Library code must not inline process.env.NODE_ENV checks of the host
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: 'dist/runtime-admin',
    emptyOutDir: true,
    sourcemap: true,
    lib: {
      entry: 'admin/src/index.ts',
      formats: ['es'],
      fileName: () => 'index.mjs',
    },
    rolldownOptions: {
      external: (id) => SHARED.some((s) => (typeof s === 'string' ? s === id : s.test(id))),
    },
  },
});
