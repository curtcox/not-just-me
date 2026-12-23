// What a problem report may hold (docs/problem-reports.md), its settings, and the vendored client.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('/lib/subetha-reports/reports.js', () => import('../vendor/subetha-reports/reports.js'));
const { actionFailed, actionStarted, describeError, recorded, reportSettings, screenName, screenOpened } = await import('../frontend/js/app/problem-reports.js');
const { PROBLEM_REPORTS } = await import('../frontend/js/app/reports-config.js');

const origin = 'https://vault.example.org';
const n = 'A'.repeat(43);
const good = { origin, topic: '@example/app-reports', key: { kty: 'EC', crv: 'P-256', x: n, y: n }, days: 30 };
const PLANTED = 'Beth and Carl must approve Safe combination 12-34-56';
const PRIVATE = /Beth|Carl|Safe|12-34-56/;

describe('problem report settings', () => {
  it('are on only when every part is right and they are for this address', () => {
    expect(reportSettings(good, origin)).toEqual({ topic: good.topic, key: good.key, days: 30 });
    const { days: _days, ...noDays } = good;
    for (const bad of [null, undefined, 'x', [], {}, noDays, { ...good, relay: 'https://x.example' }, { ...good, topic: 'public-topic' },
      { ...good, topic: '@example/a b' }, { ...good, days: 0 }, { ...good, days: 91 }, { ...good, days: '30' }, { ...good, key: null },
      { ...good, key: { ...good.key, d: n } }, { ...good, key: { ...good.key, crv: 'P-384' } }, { ...good, key: { ...good.key, x: 'short' } },
    ]) expect(reportSettings(bad, origin), JSON.stringify(bad)).toBeNull();
    expect(reportSettings(good, 'https://fork.example.net')).toBeNull();
  });

  it('in this copy are absent or complete', () => {
    if (PROBLEM_REPORTS !== null) expect(reportSettings(PROBLEM_REPORTS, PROBLEM_REPORTS.origin)).not.toBeNull();
  });
});

describe('what a problem report holds', () => {
  it('names the kind of screen, with nothing from its address', () => {
    expect(['', '#/', '#/new', '#/s/Safe', '#/s/Safe/r/12-34-56', '#/join/Safe/12-34-56', '#/here/qr/Safe/a/b/c', '#/Beth', '#/constructor'].map(screenName))
      .toEqual(['home', 'home', 'new secret', 'secret', 'request', 'invitation', 'nearby', 'home', 'home']);
    screenOpened('#/join/Safe/12-34-56');
    expect(recorded()).toContain('/app/invitation');
    expect(recorded()).not.toMatch(PRIVATE);
  });

  it('leaves out messages and everything the vault answered', () => {
    const error = Object.assign(new Error(PLANTED), { status: 409, code: 'final_loss_consent', details: { missing: ['Beth'] } });
    error.stack = `Error: ${PLANTED}\n    at api (https://vault.example.org/js/app/session.js:129:27)\nsign@https://vault.example.org/lib/packages/core/hpke.js:5:6`;
    expect(describeError(error)).toMatchObject({ name: 'Error', stack: 'at js/app/session.js:129:27\nat lib/packages/core/hpke.js:5:6' });
    actionStarted('Creating');
    actionFailed('Creating', error);
    actionFailed('opening a screen', Object.assign(new TypeError(PLANTED), { name: PLANTED }));
    actionFailed('opening a screen', PLANTED);
    expect(recorded()).toContain('Creating');
    expect(recorded()).not.toMatch(PRIVATE);
    expect(recorded()).not.toMatch(/409|final_loss|vault\.example/);
  });

  it('gets only fixed words as the names of actions', () => {
    const files = readdirSync('frontend/js/app').filter((name) => name.endsWith('.js') && !name.endsWith('.test.js'));
    const calls = files.flatMap((name) => [...readFileSync(`frontend/js/app/${name}`, 'utf8').matchAll(/(?<!function )\bact\((.{12})/g)].map((m) => `${name}: ${m[1]}`));
    expect(calls.length).toBeGreaterThan(40);
    expect(calls.filter((call) => !/: '[A-Z]/.test(call))).toEqual([]);
  });
});

it('uses SubEtha’s client exactly as published', () => {
  const dir = 'vendor/subetha-reports';
  const readme = readFileSync(`${dir}/README.md`, 'utf8');
  const hashes = { 'reports.js': '7b60a867e95a2e853d42538bc038ac06d96ddc04df028d3f9d488d1ff27d423c', LICENSE: '4b98ca359e198179443e1cd7c604f6cc579e7879122583352fbaa1bddb11ae53' };
  expect(readdirSync(dir).sort()).toEqual(['README.md', ...Object.keys(hashes)].sort());
  for (const [name, hash] of Object.entries(hashes)) {
    expect(createHash('sha256').update(readFileSync(`${dir}/${name}`)).digest('hex'), name).toBe(hash);
    expect(readme).toContain(hash);
  }
});

it('only the app’s own page may reach the report service; the public pages reach nothing', () => {
  const [everywhere, app] = readFileSync('frontend/_headers', 'utf8').split(/^\/app\/\*$/m);
  expect(everywhere).toContain("default-src 'none'");
  expect(everywhere).not.toMatch(/connect-src|script-src/);
  expect(app).toMatch(/connect-src 'self' https:\/\/devicebasedauth\.org https:\/\/subetha\.us;/);
});
