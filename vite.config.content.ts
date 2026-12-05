import { defineConfig } from 'vite';
import tsconfigPaths from 'vite-tsconfig-paths';

// Second build pass: the content script. MV3 content scripts are classic scripts (no ES modules),
// so it is bundled as a single IIFE into dist/content.js next to the side-panel build.
export default defineConfig({
  plugins: [tsconfigPaths()],
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    sourcemap: true,
    lib: {
      entry: 'src/content/index.ts',
      formats: ['iife'],
      name: 'BulkMessageDeleterContent',
      fileName: () => 'content.js',
    },
  },
});
