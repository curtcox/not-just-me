// Screenshots for the status site's UI gallery (master plan §10). Runs only when GALLERY_DIR is set
// (scripts/collect-checks.mjs sets it), so ordinary test runs write nothing.
import { test } from '@playwright/test';

const dir = process.env.GALLERY_DIR;
const PAGES = [['holding-page', '/']];
const SIZES = [['phone', { width: 390, height: 844 }], ['desktop', { width: 1280, height: 800 }]];

test.skip(!dir, 'GALLERY_DIR not set');

for (const [name, path] of PAGES) {
  for (const [size, viewport] of SIZES) {
    test(`gallery: ${name} (${size})`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto(path);
      await page.screenshot({ path: `${dir}/${name}-${size}.png`, fullPage: true });
    });
  }
}
