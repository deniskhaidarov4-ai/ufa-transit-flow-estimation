import { defineConfig, devices } from '@playwright/test';

// The app is a static site with no build step: the web server is the project's own dev server,
// started one folder up, on the port the app documents.
export default defineConfig({
  testDir: './tests',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:8352',
    headless: true,
    viewport: { width: 1400, height: 1000 }
  },
  webServer: {
    command: 'node ../serve.mjs',
    url: 'http://127.0.0.1:8352/',
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'ignore',
    stderr: 'pipe'
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }]
});
