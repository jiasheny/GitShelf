import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

export default defineConfig({
  plugins: [preact()],
  root: 'src',
  base: './',
  publicDir: false,
  server: { fs: { allow: ['..'] } },
  build: { outDir: '../dist', emptyOutDir: true },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['../tests/**/*.test.{js,jsx}'],
    setupFiles: ['../tests/setup.js'],
  },
});
