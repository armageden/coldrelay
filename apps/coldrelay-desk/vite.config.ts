import { defineConfig } from 'vite';

// The workbench bundles only its own TS (src/). The shared desk store, the vendored
// arbiter, and the runtime are loaded at runtime from their exact, unhashed URLs, so the
// page, the assistant, and the actions share one module instance — never a bundled copy.
export default defineConfig({
  publicDir: 'public',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      external: [
        '/js/desk-store.js',
        '/vendor/multi-arbiter/index.js',
        '/runtime/index.js',
        '/site.js',
      ],
    },
  },
});
