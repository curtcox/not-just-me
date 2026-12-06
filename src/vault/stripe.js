/**
 * Stripe, for topping up a prepaid balance (STATUS PL1): Checkout sessions, and the webhook that
 * credits a paid one. Card details never reach the vault: Stripe's own page takes them.
 *
 * Secrets: STRIPE_SECRET_KEY (a restricted key with Checkout Sessions: write) and
 * STRIPE_WEBHOOK_SECRET (the endpoint's signing secret). See docs/ops/setup.md §4.
 */
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { check, VaultError } from './errors.js';
import { MICRO, TOP_UP } from './billing.js';

const API = 'https://api.stripe.com/v1';
/** How old a webhook's timestamp may be, in seconds (Stripe's default tolerance). */
export const TOLERANCE = 300;

/** Stripe's form encoding of a flat object with bracketed keys. */
const form = (fields) => new URLSearchParams(Object.entries(fields).map(([k, v]) => [k, String(v)])).toString();

/**
 * @param {Record<string, any>} env
 * @param {typeof fetch} [fetcher]
 */
export function stripeClient(env, fetcher = (...a) => fetch(...a)) {
  return {
    configured: () => typeof env.STRIPE_SECRET_KEY === 'string' && env.STRIPE_SECRET_KEY.length > 0,
    /**
     * Opens a Checkout session that adds `amount` micro-dollars to `account`'s balance.
     * @param {{account: string, amount: number, origin: string}} input
     * @returns {Promise<{id: string, url: string}>}
     */
    async checkout({ account, amount, origin }) {
      check(this.configured(), 503, 'not_configured', 'Payments are not configured');
      check(Number.isSafeInteger(amount) && amount >= TOP_UP.min && amount <= TOP_UP.max && amount % TOP_UP.step === 0, 400, 'bad_amount', `Add between $${TOP_UP.min / MICRO} and $${TOP_UP.max / MICRO}, in whole dollars`);
      const response = await fetcher(`${API}/checkout/sessions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, 'content-type': 'application/x-www-form-urlencoded' },
        body: form({
          mode: 'payment',
          client_reference_id: account,
          'metadata[account]': account,
          'line_items[0][quantity]': 1,
          'line_items[0][price_data][currency]': 'usd',
          'line_items[0][price_data][unit_amount]': amount / 10_000,
          'line_items[0][price_data][product_data][name]': 'Not Just Me balance',
          success_url: `${origin}/app/#/balance?paid=1`,
          cancel_url: `${origin}/app/#/balance`,
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || typeof body.url !== 'string') throw new VaultError(502, 'payment_failed', 'Stripe did not open a payment page. Try again later.');
      return { id: body.id, url: body.url };
    },
  };
}

/**
 * Checks a webhook's Stripe-Signature header and returns the event.
 * @param {string | undefined} secret STRIPE_WEBHOOK_SECRET
 * @param {string | null} header
 * @param {string} raw the body exactly as received
 * @param {number} now seconds
 */
export function verifyWebhook(secret, header, raw, now) {
  check(typeof secret === 'string' && secret, 503, 'not_configured', 'Payments are not configured');
  const parts = String(header || '').split(',').map((p) => p.split('='));
  const t = Number(parts.find(([k]) => k === 't')?.[1]);
  const signatures = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  check(Number.isSafeInteger(t) && signatures.length, 400, 'bad_signature', 'No Stripe signature');
  check(Math.abs(now - t) <= TOLERANCE, 400, 'bad_signature', 'The Stripe signature is too old');
  const expected = bytesToHex(hmac(sha256, utf8ToBytes(secret), utf8ToBytes(`${t}.${raw}`)));
  check(signatures.some((s) => equal(s, expected)), 400, 'bad_signature', 'The Stripe signature does not match');
  try {
    return JSON.parse(raw);
  } catch {
    throw new VaultError(400, 'bad_json', 'The body is not JSON');
  }
}

/** Compares two hex strings in time that does not depend on where they differ. */
function equal(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * What a verified event credits, if anything: a paid Checkout session, in micro-dollars, using
 * Stripe's own total rather than anything the client sent.
 * @returns {{account: string, amount: number, ref: string} | null}
 */
export function creditFor(event) {
  if (event?.type !== 'checkout.session.completed' && event?.type !== 'checkout.session.async_payment_succeeded') return null;
  const s = event.data?.object;
  if (!s || s.payment_status !== 'paid' || s.currency !== 'usd' || !Number.isSafeInteger(s.amount_total) || s.amount_total <= 0) return null;
  const account = s.client_reference_id || s.metadata?.account;
  if (typeof account !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(account)) return null;
  return { account, amount: s.amount_total * 10_000, ref: `stripe:${s.id}` };
}
