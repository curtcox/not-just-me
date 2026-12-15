/**
 * How much a secret is used (decision P15, PRINCIPLES §4.3.2). Each paid year covers USE_UNITS units:
 * a change to the secret's record is CHANGE_UNITS, and reading from it is one. Past that, its owner pays
 * for another block (`secret_use` in pricing/costs.yaml). While a block is unpaid, only new requests
 * are refused: approving, vetoing and finishing a request always work (P7).
 *
 * Writing down every read would cost more than the read, so reads are counted by sampling: one in
 * SAMPLE is recorded, as SAMPLE of them. Over a block, the count is right to about one part in thirty.
 */
import { documentUnits, yearAfter } from './billing.js';

/** What one year of a secret, or one more block, covers: 3,000 changes, or 60,000 reads. */
export const USE_UNITS = 60_000;
/** A change writes about twenty rows, which cost about twenty times what a read does. */
export const CHANGE_UNITS = 20;
/** One read in this many is recorded. */
export const SAMPLE = 50;
/** The owner pays for at most one block a day, so nobody can drain their balance at once. */
const BLOCK_EVERY_MS = 24 * 3600 * 1000;
const ended = (meta) => ['destroyed', 'purged'].includes(meta.status);

/** Starts a block: the year's own, or one paid for in between. */
export function newBlock(meta, now, paid = false) {
  const { block = 0, paid_at } = meta.use || {};
  const at = new Date(now).toISOString();
  meta.use = { block: block + 1, units: 0, since: at, ...(paid ? { paid_at: at } : paid_at ? { paid_at } : {}) };
}

const current = (meta, now) => !!meta.use && now < Date.parse(yearAfter(Date.parse(meta.use.since)));

/** Adds use to the secret's record; true when this is what used up the block. */
export function addUse(meta, units, now) {
  // A block lasts a year at most, so a secret nobody can pay for opens again.
  if (!current(meta, now)) newBlock(meta, now);
  const before = meta.use.units;
  meta.use.units += units;
  return before < USE_UNITS && meta.use.units >= USE_UNITS;
}

/** When the next block is due (ms), or null while this one lasts. */
export function useDue(meta, now) {
  if (!current(meta, now) || meta.use.units < USE_UNITS) return null;
  return Math.max(now, meta.use.paid_at ? Date.parse(meta.use.paid_at) + BLOCK_EVERY_MS : 0);
}

/** What the secret's owner sees: the part of this block used so far. */
export const useView = (meta, now) => ({ used: current(meta, now) ? meta.use.units : 0, included: USE_UNITS });

/** Use methods for SecretRecord. */
export const useMethods = {
  /** Internal: counts reads that were sampled (countCall). */
  async countReads(units) {
    const meta = await this.storage.get('meta');
    if (!meta || meta.purged_at || ended(meta)) return;
    if (addUse(meta, units, this.context.now())) await this.useSpent();
    await this.storage.put('meta', meta);
  },

  /** Wakes this object soon, to pay for another block (src/vault/billing.js renewAll). */
  async useSpent() {
    const soon = this.context.now() + 60_000;
    const planned = await this.storage.getAlarm();
    if (planned === null || planned > soon) await this.storage.setAlarm(soon);
  },

  /** Internal: starts the block after `block`, which was paid for or costs its owner nothing. */
  async moreUse(block, paid) {
    const meta = await this.meta();
    if (meta.use?.block !== block) return;
    newBlock(meta, this.context.now(), paid);
    if (paid) await this.log(meta, 'secret.use_paid', { block: meta.use.block });
    await this.storage.put('meta', meta);
  },
};

/**
 * Counts one call to a secret's object, if it is sampled. Only calls that worked count, so a stranger
 * who guesses at a secret costs its owner nothing. Changes count themselves as they are logged.
 * @param {{countReads: (units: number) => Promise<void>}} record
 * @param {string} method
 * @param {any} value what the call returned
 * @param {() => number} [random]
 */
export async function countCall(record, method, value, random = Math.random) {
  if (random() * SAMPLE >= 1) return;
  // A document's content is read too, a megabyte at a time.
  await record.countReads(SAMPLE * (method === 'document' ? 1 + documentUnits(value.size) : 1));
}
