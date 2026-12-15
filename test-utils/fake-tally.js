/**
 * tally (the shared ledger, ../tally) in memory, for tests and the smoke run: the service routes
 * vendor/tally-client calls, with tally's rules for granting a lease. Adapted from hashbin.org's.
 */
const DAY = 86_400_000;
export const FAKE_TALLY_KEY = 'tly_notjustme_test';

/** @param {{now?: () => number, settle_count?: number}} [options] */
export function fakeTally({ now = () => Date.now(), settle_count = 1000 } = {}) {
  const policy = { settle_count, settle_amount_microdollars: 1_000_000, settle_max_age_ms: 7 * DAY };
  const holds = new Map();
  const leases = new Map();
  const results = new Map();
  const lease = (acct) => leases.get(acct) || { leased: 0, expires_at: 0 };
  const hold = (acct) => holds.get(acct) || 0;
  const view = (acct) => ({ account: acct, held_microdollars: hold(acct), leased_microdollars: lease(acct).leased, lease_expires_at: lease(acct).expires_at || null, withdrawal_pending: false, policy });
  const grant = (acct, want) => leases.set(acct, { leased: Math.min(Math.max(lease(acct).leased, Math.min(want, hold(acct))), hold(acct)), expires_at: now() + 30 * DAY });
  const tally = {
    /** Set true to make tally unreachable. */
    down: false,
    revenue: 0,
    calls: [],
    credits: [],
    hold,
    /** Adds to a person's allowance for this service, as they would on tally's page. */
    fund: (acct, amount) => holds.set(acct, hold(acct) + amount),
    async fetch(request) {
      const { pathname: path } = new URL(request.url);
      tally.calls.push(path);
      if (tally.down) throw new Error('tally is unreachable');
      if (request.headers.get('authorization') !== `Service ${FAKE_TALLY_KEY}`) return Response.json({ code: 'invalid_auth' }, { status: 401 });
      const body = await request.json();
      if (path === '/v1/service/leases') {
        grant(body.account, body.want_microdollars);
        return Response.json(view(body.account));
      }
      if (path === '/v1/service/settlements') {
        return Response.json({ results: body.items.map((item) => {
          if (!results.has(item.settlement_id)) {
            const accepted = Math.min(item.amount_microdollars, lease(item.account).leased, hold(item.account));
            holds.set(item.account, hold(item.account) - accepted);
            leases.set(item.account, { ...lease(item.account), leased: lease(item.account).leased - accepted });
            tally.revenue += accepted;
            grant(item.account, item.lease_want_microdollars || 0);
            results.set(item.settlement_id, { status: 200, accepted_microdollars: accepted, rejected_microdollars: item.amount_microdollars - accepted, ...view(item.account) });
          }
          return results.get(item.settlement_id);
        }) });
      }
      if (path === '/v1/service/credits') {
        const key = request.headers.get('idempotency-key');
        if (!results.has(key)) {
          if (body.into !== 'allowance' || tally.revenue < body.amount_microdollars) return Response.json({ code: 'insufficient_revenue' }, { status: 402 });
          tally.revenue -= body.amount_microdollars;
          tally.fund(body.account, body.amount_microdollars);
          tally.credits.push({ key, account: body.account, amount: body.amount_microdollars });
          results.set(key, { ok: true });
        }
        return Response.json(results.get(key));
      }
      return Response.json({ code: 'not_found' }, { status: 404 });
    },
  };
  return tally;
}
