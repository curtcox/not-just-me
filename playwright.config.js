// Browser tests for the static site in frontend/, against a real local Worker (wrangler dev, local
// mode). Set PW_CHROMIUM_PATH to use a preinstalled Chromium when the installed @playwright/test
// version does not match the downloaded browser (as in devicebasedauth.org).
import { defineConfig } from '@playwright/test';

const PORT = 8790;

export default defineConfig({
  testDir: 'frontend/tests',
  timeout: 60000,
  expect: { timeout: 10000 },
  workers: 2,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    browserName: 'chromium',
    trace: 'off',
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
  webServer: {
    command: `npx wrangler dev --env local --local --port ${PORT}`,
    url: `http://localhost:${PORT}/health`,
    reuseExistingServer: false,
    timeout: 120000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
