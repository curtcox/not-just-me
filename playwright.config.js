// Browser tests for the static site in frontend/, against a real local Worker (wrangler dev, local
// mode). Set PW_CHROMIUM_PATH to use a preinstalled Chromium when the installed @playwright/test
// version does not match the downloaded browser (as in devicebasedauth.org).
import { MINUTE_MS, SECOND_MS } from './packages/core/src/durations.js';
import { defineConfig } from '@playwright/test';

const PORT = 8790;
const DBA_PORT = 8791;
const WITNESS_PORT = 8792;

export default defineConfig({
  testDir: 'frontend/tests',
  timeout: MINUTE_MS,
  expect: { timeout: 10 * SECOND_MS },
  workers: 2,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    browserName: 'chromium',
    trace: 'off',
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
  // A fake devicebasedauth.org issuer (scripts/fake-dba-server.mjs), the time witness, and the vault
  // Worker, both pointed at it.
  webServer: [
    {
      command: `node scripts/fake-dba-server.mjs --port ${DBA_PORT}`,
      url: `http://127.0.0.1:${DBA_PORT}/.well-known/jwks.json`,
      reuseExistingServer: false,
      timeout: 30 * SECOND_MS,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: `npx wrangler dev -c witness/wrangler.toml --env local --local --port ${WITNESS_PORT} --inspector-port 9233 --var DBA_ISSUER:http://127.0.0.1:${DBA_PORT} --var VAULT_ORIGIN:http://localhost:${PORT}`,
      url: `http://localhost:${WITNESS_PORT}/health`,
      reuseExistingServer: false,
      timeout: 2 * MINUTE_MS,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      command: `npx wrangler dev --env local --local --port ${PORT} --inspector-port 9232 --var DBA_ISSUER:http://127.0.0.1:${DBA_PORT} --var 'WITNESSES:[{"id":"clock","url":"http://localhost:${WITNESS_PORT}"}]'`,
      url: `http://localhost:${PORT}/health`,
      reuseExistingServer: false,
      timeout: 2 * MINUTE_MS,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
});
