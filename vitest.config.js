import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  resolve: { alias: { 'cloudflare:workers': fileURLToPath(new URL('./test-utils/cloudflare-workers.js', import.meta.url)) } },
  test: { include: ['mobile/*.test.js', 'src/**/*.test.js', 'scripts/**/*.test.js', 'packages/**/*.test.js', 'spec/**/*.test.js', 'witness/**/*.test.js'] },
});
