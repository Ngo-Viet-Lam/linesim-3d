import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  optimizeDeps: {
    exclude: ['@mujoco/mujoco'],
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
  },
});
