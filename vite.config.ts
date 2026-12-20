import { defineConfig } from 'vite'
export default defineConfig({
  base: '/watch-party/',
  publicDir: false,
  // Discover worker-only imports before the first encode to avoid a dev
  // server reload while a room is already playing.
  optimizeDeps: { include: ['mediabunny', '@mediabunny/aac-encoder', '@mediabunny/ac3'] },
  worker: { format: 'es' },
  build: { assetsInlineLimit: 0 },
})
