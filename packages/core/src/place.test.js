import { describe, expect, it } from 'vitest';
import { generateKeyPair } from './hpke.js';
import { MAX_CELLS, cellAt, distanceMetres, isPlaceDefinition, isWeakPlace, openPlace, placeDefinition, placeDigest, sealPlace, weakPlace } from './place.js';

const SALT = 'ab'.repeat(32);
const CHICAGO = { lat_e6: 41878100, lon_e6: -87629800 };
// A point `metres` north (bearing 0) or east (90) of Chicago's centre.
const offset = (metres, bearing) => {
  const lat = CHICAGO.lat_e6 / 1e6;
  const dLat = (metres * Math.cos((bearing * Math.PI) / 180)) / 111320;
  const dLon = (metres * Math.sin((bearing * Math.PI) / 180)) / (111320 * Math.cos((lat * Math.PI) / 180));
  return { lat: lat + dLat, lon: CHICAGO.lon_e6 / 1e6 + dLon };
};

describe('private weak places (R5.4)', () => {
  it('names the cells of the circle by keyed hashes, without coordinates', () => {
    const d = placeDefinition({ ...CHICAGO, radius_m: 200 }, { salt: SALT });
    expect(isPlaceDefinition(d)).toBe(true);
    const weak = weakPlace(d);
    expect(isWeakPlace(weak)).toBe(true);
    expect(weak.radius_m).toBe(200);
    expect(weak.cells.length).toBeGreaterThan(30);
    expect(weak.cells.length).toBeLessThan(80);
    expect(JSON.stringify(weak)).not.toMatch(/(?<![A-Za-z0-9_+/])(41\.?878|87\.?629)/);
    // Another salt names the same circle with unrelated cells.
    const other = weakPlace(placeDefinition({ ...CHICAGO, radius_m: 200 }, { salt: 'cd'.repeat(32) }));
    expect(other.cells.filter((c) => weak.cells.includes(c))).toEqual([]);
  });

  it('puts a phone inside the circle in one of its cells, and one well outside in none', () => {
    const d = placeDefinition({ ...CHICAGO, radius_m: 200 }, { salt: SALT });
    const { cells } = weakPlace(d);
    for (const bearing of [0, 45, 90, 135, 180, 225, 270, 315]) {
      for (const m of [0, 50, 120]) expect(cells).toContain(cellAt(d, offset(m, bearing)));
      expect(cells).not.toContain(cellAt(d, offset(300, bearing)));
    }
    expect(distanceMetres(offset(0, 0), offset(1000, 90))).toBeCloseTo(1000, -1);
  });

  it('keeps the salt and grid for a smaller place, so its cells are a subset of the old ones', () => {
    const old = placeDefinition({ ...CHICAGO, radius_m: 1000 }, { salt: SALT });
    const smaller = placeDefinition({ ...CHICAGO, radius_m: 500 }, { like: old });
    expect([smaller.salt, smaller.lat_step, smaller.lon_step]).toEqual([old.salt, old.lat_step, old.lon_step]);
    const a = weakPlace(old).cells;
    expect(weakPlace(smaller).cells.every((c) => a.includes(c))).toBe(true);
    // A place far bigger than the old grid allows gets a new grid and salt.
    const tiny = placeDefinition({ ...CHICAGO, radius_m: 50 }, { salt: SALT });
    const huge = placeDefinition({ ...CHICAGO, radius_m: 5000 }, { like: tiny });
    expect(huge.salt).not.toBe(SALT);
    expect(weakPlace(huge).cells.length).toBeLessThanOrEqual(MAX_CELLS);
  });

  it('seals the definition to a custodian, who checks it against the procedure', () => {
    const d = placeDefinition({ ...CHICAGO, radius_m: 250 });
    const weak = weakPlace(d);
    const { publicKey, secretKey } = generateKeyPair();
    const sealed = sealPlace(publicKey, d, { secret: 'sec_1' });
    expect(openPlace(secretKey, sealed, { secret: 'sec_1', weak })).toEqual(d);
    expect(() => openPlace(secretKey, sealed, { secret: 'sec_2', weak })).toThrow();
    expect(() => openPlace(secretKey, sealed, { secret: 'sec_1', weak: { ...weak, cells: weak.cells.slice(1) } })).toThrow();
    // A sealed definition that does not give the procedure's cells is refused even if it opens.
    const elsewhere = placeDefinition({ lat_e6: 0, lon_e6: 0, radius_m: 250 });
    const lying = sealPlace(publicKey, elsewhere, { secret: 'sec_1', weak });
    expect(() => openPlace(secretKey, lying, { secret: 'sec_1', weak })).toThrow(/does not match/);
    expect(placeDigest(weak)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses malformed places', () => {
    const weak = weakPlace(placeDefinition({ ...CHICAGO, radius_m: 200 }, { salt: SALT }));
    expect(isWeakPlace({ ...weak, cells: [...weak.cells].reverse() })).toBe(false);
    expect(isWeakPlace({ ...weak, cells: [] })).toBe(false);
    expect(isWeakPlace({ ...weak, radius_m: 20 })).toBe(false);
    expect(isWeakPlace({ ...weak, lat_e6: 1 })).toBe(false);
    expect(isWeakPlace({ ...weak, cells: [weak.cells[0], weak.cells[0]] })).toBe(false);
    expect(() => placeDefinition({ lat_e6: 91e6, lon_e6: 0, radius_m: 200 })).toThrow();
  });
});
