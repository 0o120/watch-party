import { defineConfig } from 'vite'
export default defineConfig({
  base: '/watch-party/',
  publicDir: false,
  worker: { format: 'es' },
  build: { assetsInlineLimit: 0 },
})
