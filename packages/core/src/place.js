/**
 * Weak places kept private to custodians (R5.4, task W2; spec/procedure.md §3.1). The procedure
 * holds no coordinates: a weak place is a set of grid cells covering its circle, each named by a
 * keyed hash under a salt that only the custodians hold. A phone sends the hash of the cell it is
 * in, so the vault can check membership without learning where the place, or the phone, is.
 *
 * The place's definition (centre, radius, salt and grid) is sealed with HPKE to each custodian's
 * keys. Whoever opens it checks that it gives exactly the procedure's cells, so a wrong definition
 * cannot be passed off.
 */
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { canonicalJson } from './audit.js';
import { open, seal } from './hpke.js';

/** Whether a place is proved by an anchor, which then holds a share: seen by it, or seen and heard. */
export const anchored = (place) => place?.strength === 'witnessed' || place?.strength === 'sensed';

/** Hex digits of a cell's name (128 bits). */
export const CELL_HEX = 32;
/** At most this many cells in one place. */
export const MAX_CELLS = 512;
/** A weak place's radius, in metres. */
export const MIN_RADIUS_M = 50;
export const MAX_RADIUS_M = 5000;

const CELL = new RegExp(`^[0-9a-f]{${CELL_HEX}}$`);
const SALT = /^[0-9a-f]{64}$/;
const MICRODEGREE_M = 0.11132; // metres per microdegree of latitude
const INFO = new TextEncoder().encode('notjustme-place/1');

/** Great-circle distance in metres between {lat, lon} points in degrees. */
export function distanceMetres(p, q) {
  const rad = Math.PI / 180;
  const h = Math.sin(((q.lat - p.lat) * rad) / 2) ** 2 + Math.cos(p.lat * rad) * Math.cos(q.lat * rad) * Math.sin(((q.lon - p.lon) * rad) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

/**
 * Whether a value is a valid place definition.
 * @param {any} d
 */
export function isPlaceDefinition(d) {
  return !!d && typeof d === 'object' && Object.keys(d).sort().join() === 'lat_e6,lat_step,lon_e6,lon_step,radius_m,salt,v' && d.v === 1 &&
    [d.lat_e6, d.lon_e6, d.radius_m, d.lat_step, d.lon_step].every(Number.isSafeInteger) && Math.abs(d.lat_e6) <= 90e6 && Math.abs(d.lon_e6) <= 180e6 &&
    d.radius_m >= MIN_RADIUS_M && d.radius_m <= MAX_RADIUS_M && d.lat_step >= 1 && d.lon_step >= 1 && SALT.test(d.salt);
}

/**
 * A place definition. The grid's cells are about a quarter of the radius across. Pass `like` (the
 * place it replaces) to keep its salt and grid, so cells of the two can be compared: a smaller area
 * is then a subset of the old cells (spec/changes.md). A new salt and grid are chosen when there is
 * no earlier place, or when the old grid would need too many cells.
 * @param {{lat_e6: number, lon_e6: number, radius_m: number}} where
 * @param {{like?: any, salt?: string}} [options] salt: for tests and vectors
 */
export function placeDefinition({ lat_e6, lon_e6, radius_m }, { like, salt } = {}) {
  if (like && isPlaceDefinition(like)) {
    const kept = { v: 1, lat_e6, lon_e6, radius_m, salt: like.salt, lat_step: like.lat_step, lon_step: like.lon_step };
    if (isPlaceDefinition(kept) && coveringCells(kept).length <= MAX_CELLS) return kept;
  }
  const latStep = Math.max(1, Math.round(radius_m / 4 / MICRODEGREE_M));
  const lonStep = Math.max(1, Math.round(latStep / Math.max(Math.cos((lat_e6 / 1e6) * (Math.PI / 180)), 0.01)));
  const d = { v: 1, lat_e6, lon_e6, radius_m, salt: salt || bytesToHex(crypto.getRandomValues(new Uint8Array(32))), lat_step: latStep, lon_step: lonStep };
  if (!isPlaceDefinition(d)) throw new Error('not a place: microdegrees and a radius of 50–5000 m');
  return d;
}

/** The grid cell holding a point, in microdegrees. */
export function cellIndex(d, lat_e6, lon_e6) {
  return [Math.floor(lat_e6 / d.lat_step), Math.floor(lon_e6 / d.lon_step)];
}

/** A cell's name: a keyed hash under the place's salt, so only custodians can make or read one. */
export function cellName(d, [i, j]) {
  const message = new TextEncoder().encode(`notjustme-place-cell/1|${d.lat_step}|${d.lon_step}|${i}|${j}`);
  return bytesToHex(hmac(sha256, hexToBytes(d.salt), message)).slice(0, CELL_HEX);
}

/** The cells whose centres lie within the radius, and always the centre's own cell. */
function coveringCells(d) {
  const centre = { lat: d.lat_e6 / 1e6, lon: d.lon_e6 / 1e6 };
  const [ci, cj] = cellIndex(d, d.lat_e6, d.lon_e6);
  const latCells = Math.ceil(d.radius_m / (d.lat_step * MICRODEGREE_M)) + 1;
  const lonCells = Math.ceil(d.radius_m / (d.lon_step * MICRODEGREE_M * Math.max(Math.cos(centre.lat * (Math.PI / 180)), 0.01))) + 1;
  const out = [[ci, cj]];
  for (let i = ci - latCells; i <= ci + latCells; i++) {
    for (let j = cj - lonCells; j <= cj + lonCells; j++) {
      if (i === ci && j === cj) continue;
      const at = { lat: ((i + 0.5) * d.lat_step) / 1e6, lon: ((j + 0.5) * d.lon_step) / 1e6 };
      if (distanceMetres(centre, at) <= d.radius_m) out.push([i, j]);
      if (out.length > 4 * MAX_CELLS) return out;
    }
  }
  return out;
}

/**
 * What the procedure holds for a weak place: its radius and its cells' names, sorted.
 * @param {any} d a place definition
 * @returns {{radius_m: number, cells: string[]}}
 */
export function weakPlace(d) {
  const cells = [...new Set(coveringCells(d).map((c) => cellName(d, c)))].sort();
  if (cells.length > MAX_CELLS) throw new Error('too many cells for one place');
  return { radius_m: d.radius_m, cells };
}

/**
 * Whether a procedure's `place.weak` is well formed: a radius and 1 to MAX_CELLS sorted, distinct
 * cell names.
 * @param {any} w
 */
export function isWeakPlace(w) {
  return !!w && typeof w === 'object' && !Array.isArray(w) && Object.keys(w).sort().join() === 'cells,radius_m' && Number.isSafeInteger(w.radius_m) &&
    w.radius_m >= MIN_RADIUS_M && w.radius_m <= MAX_RADIUS_M && Array.isArray(w.cells) && w.cells.length >= 1 && w.cells.length <= MAX_CELLS &&
    w.cells.every((c, i) => typeof c === 'string' && CELL.test(c) && (i === 0 || w.cells[i - 1] < c));
}

/** A digest naming a weak place, which a sealed definition is bound to. */
export function placeDigest(weak) {
  return bytesToHex(sha256(new TextEncoder().encode(canonicalJson({ radius_m: weak.radius_m, cells: weak.cells }))));
}

/**
 * The name of the cell a phone is in, for a `notjustme-place/1` statement.
 * @param {any} d the place definition the phone opened
 * @param {{lat: number, lon: number}} at degrees
 */
export function cellAt(d, { lat, lon }) {
  return cellName(d, cellIndex(d, Math.round(lat * 1e6), Math.round(lon * 1e6)));
}

const aadOf = (secret, weak) => new TextEncoder().encode(`${secret}|${placeDigest(weak)}`);

/**
 * Seals a place definition to one custodian key, bound to the secret and to the cells it gives.
 * @param {Uint8Array | string} publicKey
 * @param {any} d
 * @param {{secret: string, weak?: {radius_m: number, cells: string[]}}} where weak: weakPlace(d) if not given
 * @returns {string} hex
 */
export function sealPlace(publicKey, d, { secret, weak = weakPlace(d) }) {
  const key = typeof publicKey === 'string' ? hexToBytes(publicKey) : publicKey;
  return bytesToHex(seal(key, new TextEncoder().encode(canonicalJson(d)), { info: INFO, aad: aadOf(secret, weak) }));
}

/**
 * Opens a sealed place definition, and checks that it gives exactly the procedure's cells.
 * @param {Uint8Array | import('./hpke.js').Recipient} recipient the custodian's key, or a hardware key's dh step
 * @param {string} sealed hex
 * @param {{secret: string, weak: {radius_m: number, cells: string[]}}} where the procedure's weak place
 */
export function openPlace(recipient, sealed, { secret, weak }) {
  const d = JSON.parse(new TextDecoder().decode(open(recipient, hexToBytes(sealed), { info: INFO, aad: aadOf(secret, weak) })));
  if (!isPlaceDefinition(d)) throw new Error('not a place definition');
  const mine = weakPlace(d);
  if (mine.radius_m !== weak.radius_m || mine.cells.join() !== weak.cells.join()) throw new Error("this place does not match the procedure's cells");
  return d;
}

/**
 * Seals a place definition to every custodian key in a `/secrets/:id/keys` answer's `people`, as
 * `place_seals` (key id to sealed hex). Anchor keys get none: an anchor holds only its own share.
 * @param {Record<string, {key_id: string, public_key: string, label?: string}[]>} people
 * @param {any} d
 * @param {{secret: string}} where
 */
export function sealPlaceTo(people, d, { secret }) {
  const weak = weakPlace(d);
  const out = {};
  for (const key of Object.values(people).flat()) if (!key.label?.startsWith('anchor-')) out[key.key_id] = sealPlace(key.public_key, d, { secret, weak });
  return out;
}
