/**
 * Where this copy of the app sends problem reports, or null for nowhere: then there is no button and
 * nothing can be sent. Set it to your own topic (docs/problem-reports.md):
 *
 *   { origin: 'https://vault.example.org', topic: '@you/myapp-reports',
 *     key: { kty: 'EC', crv: 'P-256', x: '…', y: '…' }, days: 30 }
 *
 * `origin` is the one address these settings are for, so a fork at another address does not send its
 * people's reports to the first owner. The key is public; never put the private part (`d`) here.
 */
export const PROBLEM_REPORTS = null;
