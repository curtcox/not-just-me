import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { alignmentPositions, dataCodewords, encodeQr, formatBits, gfMul, penalty, qrPath, versionBits } from './qr.js';

const hashOf = (qr) => bytesToHex(sha256(new TextEncoder().encode(qr.dark.map((r) => r.map((b) => (b ? 1 : 0)).join('')).join('\n'))));
const LINK = `https://notjustme.us/app/#/here/qr/sec_0123456789abcdef/parents/${'d'.repeat(64)}/ABCD2345/${'e'.repeat(64)}/WXYZ6789`;

describe('QR encoder', () => {
  it('has the standard capacities, format and version bits, and alignment positions', () => {
    expect([1, 2, 3, 4].map((v) => dataCodewords(v, 'M'))).toEqual([16, 28, 44, 64]);
    expect(['L', 'M', 'Q', 'H'].map((l) => dataCodewords(1, l))).toEqual([19, 16, 13, 9]);
    expect(['L', 'M', 'Q', 'H'].map((l) => dataCodewords(40, l))).toEqual([2956, 2334, 1666, 1276]);
    expect(formatBits('M', 0)).toBe(0x5412);
    expect(formatBits('L', 0)).toBe(0x77c4);
    expect(formatBits('H', 7)).toBe(0x083b);
    expect(versionBits(7)).toBe(0x07c94);
    expect(versionBits(40)).toBe(0x28c69);
    expect(alignmentPositions(1)).toEqual([]);
    expect(alignmentPositions(7)).toEqual([6, 22, 38]);
    expect(alignmentPositions(32)).toEqual([6, 34, 60, 86, 112, 138]);
    expect(alignmentPositions(40)).toEqual([6, 30, 58, 86, 114, 142, 170]);
    expect(gfMul(0x80, 0x02)).toBe(0x1d);
  });

  // Each of these was read back by OpenCV's QR decoder when it was pinned (2026-12-15), as were 96
  // codes over versions 1–27, every level and every mask.
  it('matches codes checked by an independent decoder', () => {
    const cases = [
      ['https://notjustme.us', 'M', 2, 2, 'aa7e570235371802dddb7c549ad3688c193bbc3eca0cfaab7a6470bd938805dd'],
      [LINK, 'M', 10, 2, '7279dd6be6d560d51a4387e41000faa4f6df131e34da5dbc680610712e659dc8'],
      ['é'.repeat(300), 'H', 27, 2, '85c2989a307a78f8e0e1ed31043e067c98080e756d2593a9f845e88ce0997cd6'],
    ];
    for (const [text, level, version, mask, hash] of cases) {
      const qr = encodeQr(text, { level });
      expect([qr.version, qr.size, qr.mask, hashOf(qr)]).toEqual([version, version * 4 + 17, mask, hash]);
    }
  });

  it('picks the smallest version that holds the text, and refuses text too long for any', () => {
    expect(encodeQr('x'.repeat(14)).version).toBe(1);
    expect(encodeQr('x'.repeat(15)).version).toBe(2);
    expect(encodeQr('x'.repeat(2953), { level: 'L' }).version).toBe(40);
    expect(() => encodeQr('x'.repeat(2954), { level: 'L' })).toThrow(/too long/);
    expect(() => encodeQr('x', { level: 'Z' })).toThrow(/level/);
  });

  it('chooses the mask with the lowest penalty, and keeps a mask it is given', () => {
    const scores = [0, 1, 2, 3, 4, 5, 6, 7].map((mask) => penalty(encodeQr(LINK, { mask })));
    expect(scores[encodeQr(LINK).mask]).toBe(Math.min(...scores));
    expect(encodeQr(LINK, { mask: 5 }).mask).toBe(5);
  });

  it('draws the finder patterns and a quiet zone in its SVG path', () => {
    const qr = encodeQr('hi');
    const corner = qr.dark.slice(0, 7).map((r) => r.slice(0, 7).map((b) => (b ? 1 : 0)).join(''));
    expect(corner).toEqual(['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111']);
    const path = qrPath(qr);
    expect(path.startsWith('M4 4h1v1h-1z')).toBe(true);
    expect(path.match(/M/g).length).toBe(qr.dark.flat().filter(Boolean).length);
  });
});
