import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { renameSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  server: {
    port: 5173,
    strictPort: true,
    open: '/',
  },
  plugins: [
    viteSingleFile({ removeViteModuleLoader: true }),
    {
      name: 'rename-standalone-dist-output',
      closeBundle() {
        const builtHtml = resolve(__dirname, 'dist/index.html');
        const standaloneOut = resolve(__dirname, 'dist/gcode-visualiser.html');
        if (existsSync(builtHtml)) {
          renameSync(builtHtml, standaloneOut);
        }
      },
    },
  ],
  build: {
    rollupOptions: {
      input: resolve(__dirname, 'index.html'),
    },
  },
  test: {
    include: ['tests/unit/**/*.test.js'],
  },
});
