import { defineConfig } from 'vite'
export default defineConfig({
  base: '/watch-party/',
  publicDir: false,
  optimizeDeps: { include: ['mediabunny'] },
  worker: { format: 'es' },
  build: { assetsInlineLimit: 0 },
})
