import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['src/**/*.test.js', 'scripts/**/*.test.js', 'packages/**/*.test.js', 'spec/**/*.test.js'] } });
