import { defineConfig } from '@playwright/test'

const baseURL = process.env.LIVE_URL || 'http://localhost:4173/watch-party/'
export default defineConfig({
  testDir: 'tests',
  testMatch: '*.spec.mjs',
  timeout: 120000,
  workers: 1,
  reporter: 'list',
  use: {
    channel: process.env.BROWSER_CHANNEL || 'chrome',
    baseURL,
    headless: true,
    launchOptions: {
      args: [
        ...(process.env.MAC_WEBKIT ? ['--allow-loopback-in-peer-connection'] : []),
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
      ],
    },
    actionTimeout: 10000,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
  webServer: process.env.LIVE_URL
    ? undefined
    : [
        {
          command: 'npm run preview -- --port 4173 --strictPort',
          url: baseURL,
          reuseExistingServer: true,
        },
        {
          command: 'npm run dev -- --port 5173 --strictPort',
          url: 'http://localhost:5173/watch-party/',
          reuseExistingServer: true,
        },
      ],
})
