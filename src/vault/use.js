/**
 * How much a secret is used (decision P15, PRINCIPLES §4.3.2). Each paid year covers USE_UNITS units:
 * a change to the secret's record is CHANGE_UNITS, and reading from it is one. Past that, its owner pays
 * for another block (`secret_use` in pricing/costs.yaml). While a block is unpaid, only new requests
 * are refused: approving, vetoing and finishing a request always work (P7).
 *
 * Any custodian may pay for that block instead, say when the owner has died (^custodian-pays). Paying
 * gives them nothing else: no more say, and nothing more to see.
 *
 * Writing down every read would cost more than the read, so reads are counted by sampling: one in
 * SAMPLE is recorded, as SAMPLE of them. Over a block, the count is right to about one part in thirty.
 */
import { DAY_MS, MINUTE_MS } from '../../packages/core/index.js';
import { documentUnits, PRICES, yearAfter } from './billing.js';
import { check } from './errors.js';

/** What one year of a secret, or one more block, covers: 3,000 changes, or 60,000 reads. */
export const USE_UNITS = 60_000;
/** A change writes about twenty rows, which cost about twenty times what a read does. */
export const CHANGE_UNITS = 20;
/** One read in this many is recorded. */
export const SAMPLE = 50;
/** The owner pays for at most one block a day, so nobody can drain their balance at once. */
const BLOCK_EVERY_MS = DAY_MS;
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

/** What every custodian sees while new requests wait for a block to be paid for: its price, or null. */
export const moreUseView = (meta, now) => {
  const due = useDue(meta, now);
  return due !== null && due <= now ? { price: PRICES.secret_use, block: meta.use.block } : null;
};

/** Internal: counts reads that were sampled (countCall). */
export async function countReads(record, units) {
  const meta = await record.store.readMeta();
  if (!meta || meta.purged_at || ended(meta)) return;
  if (addUse(meta, units, record.context.now())) await record.useSpent();
  await record.store.saveMeta(meta);
}

/** Wakes this object soon, to pay for another block (src/vault/billing.js renewAll). */
export async function useSpent(record) {
  const soon = record.context.now() + MINUTE_MS;
  const planned = await record.store.renewalAlarm();
  if (planned === null || planned > soon) await record.store.setRenewalAlarm(soon);
}

/**
 * Internal: starts the block after `block`, which was paid for or costs its payer nothing.
 * @param {import('./secret.js').SecretRecord} record
 * @param {string} [by] the custodian who paid, when it was not the owner's balance
 * @returns {Promise<boolean>} false when that block is already over, so a charge for it is given back
 */
export async function moreUse(record, block, paid, by) {
  const meta = await record.meta();
  if (meta.use?.block !== block) return false;
  newBlock(meta, record.context.now(), paid);
  if (paid) await record.log(meta, 'secret.use_paid', { block: meta.use.block, ...(by ? { by } : {}) });
  await record.store.saveMeta(meta);
  return true;
}

/**
 * The block a custodian would pay for (payForUse). Someone who is not a custodian learns nothing.
 * @returns {Promise<{person: string, block: number, due: number}>}
 */
export async function useBlock(record, account) {
  const meta = await record.meta();
  const person = record.personOf(meta, account);
  check(!ended(meta), 'secret_ended', 'This secret was destroyed.');
  const now = record.context.now();
  const due = useDue(meta, now);
  check(due !== null, 'use_not_due', 'This secret\'s use is paid for. Nothing more is needed.');
  check(due <= now, 'use_paid_today', `A block was paid for less than a day ago. Another can be paid for after ${new Date(due).toLocaleString('en-US', { timeZone: 'UTC' })} UTC.`);
  return { person, block: meta.use.block, due };
}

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
