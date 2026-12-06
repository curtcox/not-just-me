// Browser tests for the static site in frontend/, against a real local Worker (wrangler dev, local
// mode). Set PW_CHROMIUM_PATH to use a preinstalled Chromium when the installed @playwright/test
// version does not match the downloaded browser (as in devicebasedauth.org).
import { defineConfig } from '@playwright/test';

const PORT = 8790;
const DBA_PORT = 8791;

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
  // A fake devicebasedauth.org issuer (scripts/fake-dba-server.mjs), and the Worker pointed at it.
  webServer: [
    {
      command: `node scripts/fake-dba-server.mjs --port ${DBA_PORT}`,
      url: `http://127.0.0.1:${DBA_PORT}/.well-known/jwks.json`,
      reuseExistingServer: false,
      timeout: 30000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: `npx wrangler dev --env local --local --port ${PORT} --var DBA_ISSUER:http://127.0.0.1:${DBA_PORT}`,
      url: `http://localhost:${PORT}/health`,
      reuseExistingServer: false,
      timeout: 120000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
});
