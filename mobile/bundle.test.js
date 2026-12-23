// The native shells' bundle (task M1, spec/native.md §1): the web app's files, the vault's origin
// pinned, and the web app's own policy, never the browser tests.
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { bundle } from './bundle.mjs';

describe('the native bundle', () => {
  it('copies the app, pins the origin, and keeps the web app\'s policy', () => {
    if (!existsSync('frontend/lib')) execFileSync(process.execPath, ['scripts/build-frontend.mjs']);
    const out = bundle({ origin: 'https://staging.notjustme.us', out: join(mkdtempSync(join(tmpdir(), 'njm-')), 'www'), build: false });
    for (const file of ['index.html', 'app/index.html', 'js/app/main.js', 'js/app/native.js', 'lib/packages/core/hpke.js', 'css/app.css']) expect(existsSync(join(out, file)), file).toBe(true);
    for (const file of ['tests', '_headers']) expect(existsSync(join(out, file)), file).toBe(false);
    const page = readFileSync(join(out, 'index.html'), 'utf8');
    expect(page).toContain('<meta name="njm-origin" content="https://staging.notjustme.us">');
    const policy = page.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
    expect(policy).toContain("connect-src 'self' https://devicebasedauth.org https://staging.notjustme.us");
    expect(policy).not.toContain('subetha.us');
    expect(policy).toContain("default-src 'none'");
    expect(policy).not.toContain('frame-ancestors');
    // The import map's hash still matches, so the page runs.
    expect(policy).toMatch(/script-src 'self' 'sha256-[^']+'/);
  });

  it('refuses an origin that is not https', () => {
    expect(() => bundle({ origin: 'http://notjustme.us', build: false })).toThrow(/https origin/);
    expect(() => bundle({ origin: 'https://notjustme.us/app', build: false })).toThrow(/https origin/);
  });
});
