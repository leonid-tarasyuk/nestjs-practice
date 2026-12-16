import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    setupFiles: ['test/setup.ts'],
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/modules/cart/**/*.ts'],
      exclude: ['**/*.spec.ts', '**/*.module.ts', '**/dto/**'],
    },
  },
  // SWC keeps decorator metadata, which esbuild (Vitest default) drops.
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
