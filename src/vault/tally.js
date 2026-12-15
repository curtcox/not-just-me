/**
 * Money lives in tally, the ledger shared with devicebasedauth.org and the other services
 * (^tally-balances, PRINCIPLES §4.1.1; tally's docs/ADDING_A_SERVICE.md). A person gives this service
 * an allowance there. What they spend here is metered in their CustodianDO against a lease on that
 * allowance, and settled in batches from the object's alarm. Card payments, refunds and disputes
 * are tally's. The payer is the person's devicebasedauth.org account, unchanged.
 *
 * tally's client is vendored unmodified in vendor/tally-client/.
 */
import { createMeter, localMeter } from '../../vendor/tally-client/index.js';

export const SERVICE = 'notjustme';
const ORIGIN = 'https://tally.devicebasedauth.org';
/**
 * What to lease at a time, in micro-dollars: enough for about a thousand notices, so that tally
 * being unreachable for a while does not stop the notices that let people veto a request.
 */
const LEASE_WANT = 1_000_000;
/** Below this much left on the lease, a charge renews it ahead of need (src/vault/billing.js). */
export const LEASE_LOW = 100_000;

/** tally's address: TALLY_ORIGIN if it is usable (http only to this machine, in local mode), or null. */
function originOf(env) {
  try {
    const url = new URL(env.TALLY_ORIGIN);
    const local = env.ENVIRONMENT === 'local' && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    return !url.username && !url.password && (url.protocol === 'https:' || local) ? url.origin : null;
  } catch {
    return null;
  }
}

/** Where a person adds money or allowance: tally's page for this service. */
export const topupUrl = (env) => `${originOf(env) || ORIGIN}/?service=${SERVICE}`;

/**
 * How this deployment reaches tally: the TALLY service binding, or HTTPS to TALLY_ORIGIN, with the
 * service key TALLY_KEY. Without both, every charge is refused: paid work fails closed.
 * @param {Record<string, any>} env
 * @param {typeof fetch} [fetcher]
 */
export function tallyClient(env, fetcher = (request) => fetch(request)) {
  const origin = originOf(env);
  const send = env.TALLY?.fetch ? (request) => env.TALLY.fetch(request) : origin && fetcher;
  const configured = !!(send && env.TALLY_KEY);
  return {
    configured,
    /** The meter over one person's storage. Make one per Durable Object: its locks are in memory. */
    meter(storage, now) {
      const options = { storage, now, policy: { leaseWant: LEASE_WANT } };
      if (configured) return createMeter({ ...options, service: SERVICE, ledger: { fetch: send, key: env.TALLY_KEY, origin: origin || ORIGIN } });
      const unavailable = async () => ({ ok: false, code: 'ledger_unavailable' });
      return { ...localMeter(options), authorize: unavailable, refresh: unavailable, flush: async () => ({ sent: 0, failed: 0, next_at: null }) };
    },
    /**
     * Pays `amount` back from this service's revenue into the person's allowance, once per `key`.
     * @returns {Promise<boolean>} whether tally confirmed it
     */
    async credit(account, amount, key, reason) {
      if (!configured) return false;
      try {
        const response = await send(new Request(`${origin || ORIGIN}/v1/service/credits`, {
          method: 'POST',
          headers: { authorization: `Service ${env.TALLY_KEY}`, 'content-type': 'application/json', 'idempotency-key': key },
          body: JSON.stringify({ account, amount_microdollars: amount, reason, into: 'allowance' }),
        }));
        return response.ok;
      } catch {
        return false;
      }
    },
  };
}
