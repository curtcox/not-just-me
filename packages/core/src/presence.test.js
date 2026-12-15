import { describe, expect, it } from 'vitest';
import { ALPHABET, CODE_LENGTH, MAX_AGE_MS, acceptPresence, everyonePresent, mustBePresent, newCode, newPresenceState, normalizeCode, recordShown, nearbyLink, parseNearby } from './presence.js';

const t0 = Date.parse('2026-12-07T16:00:00Z');

describe('presence codes at an anchor', () => {
  it('makes unambiguous codes and reads what people type', () => {
    const code = newCode();
    expect(code).toHaveLength(CODE_LENGTH);
    expect([...code].every((c) => ALPHABET.includes(c))).toBe(true);
    expect(normalizeCode(' ab3d-ef7h ')).toBe('AB3DEF7H');
  });

  it('accepts a fresh code it showed, for that request, once', () => {
    const state = newPresenceState();
    recordShown(state, { code: 'AAAA2222', request: 'r1', shown_at: t0 });
    const statement = { request: 'r1', anchor: 'parents', person: 'me', code: 'aaaa-2222' };
    expect(acceptPresence(state, { ...statement, anchor: 'office' }, { anchor: 'parents', now: t0 })).toMatchObject({ ok: false });
    expect(acceptPresence(state, { ...statement, request: 'r2' }, { anchor: 'parents', now: t0 })).toMatchObject({ ok: false });
    expect(acceptPresence(state, statement, { anchor: 'parents', now: t0 + MAX_AGE_MS + 1 })).toMatchObject({ ok: false, reason: 'that code is too old' });
    expect(acceptPresence(state, statement, { anchor: 'parents', now: t0 + 5000 })).toEqual({ ok: true });
    expect(acceptPresence(state, { ...statement, person: 'wife' }, { anchor: 'parents', now: t0 + 6000 })).toMatchObject({ ok: false, reason: 'that code was already used' });
    expect(everyonePresent(state, 'r1', ['me'])).toBe(true);
    expect(everyonePresent(state, 'r1', ['me', 'wife'])).toBe(false);
    expect(everyonePresent(state, 'r1', [])).toBe(false);
  });

  it('forgets codes older than the window', () => {
    const state = newPresenceState();
    recordShown(state, { code: 'OLD22222', request: 'r1', shown_at: t0 });
    recordShown(state, { code: 'NEW22222', request: 'r1', shown_at: t0 + MAX_AGE_MS + 1 });
    expect([...state.shown.keys()]).toEqual(['NEW22222']);
  });

  it('names who must be present', () => {
    const r = { requester: 'me', approved: ['wife', 'brother'] };
    expect(mustBePresent({ who: 'requester' }, r)).toEqual(['me']);
    expect(mustBePresent({ who: 'each_approver' }, r)).toEqual(['wife', 'brother']);
    expect(mustBePresent({ who: 'everyone' }, r)).toEqual(['me', 'wife', 'brother']);
  });
});

describe('nearby links, served by an anchor over NFC, Bluetooth or a QR code', () => {
  it('carry the current code for each open request, and read back', () => {
    const link = nearbyLink({ origin: 'https://notjustme.us', via: 'nfc', secret: 'sec_1', anchor: 'parents', codes: [{ request: 'd1', code: 'ABCD2345' }, { request: 'd2', code: 'WXYZ6789' }] });
    expect(link).toBe('https://notjustme.us/app/#/here/nfc/sec_1/parents/d1/ABCD2345/d2/WXYZ6789');
    const parts = new URL(link).hash.split('/').slice(2);
    expect(parseNearby(parts)).toEqual({ via: 'nfc', secret: 'sec_1', anchor: 'parents', codes: [{ request: 'd1', code: 'ABCD2345' }, { request: 'd2', code: 'WXYZ6789' }] });
  });

  it('say when they came from a scanned QR code', () => {
    const link = nearbyLink({ origin: 'https://notjustme.us', via: 'qr', secret: 'sec_1', anchor: 'parents', codes: [{ request: 'd1', code: 'ABCD2345' }] });
    expect(parseNearby(new URL(link).hash.split('/').slice(2)).via).toBe('qr');
  });

  it('refuse anything else', () => {
    expect(parseNearby(['typed', 'sec_1', 'parents', 'd1', 'ABCD2345'])).toBeNull();
    expect(parseNearby(['nfc', 'sec_1', 'parents', 'd1'])).toBeNull();
    expect(parseNearby(['nfc', 'sec_1', 'parents'])).toBeNull();
    expect(parseNearby(['nfc', 'sec 1', 'parents', 'd1', 'A'])).toBeNull();
    expect(parseNearby(['ble', 's', 'a', ...Array(10).fill('x')])).toBeNull();
    expect(() => nearbyLink({ origin: 'https://x', via: 'radio', secret: 's', anchor: 'a', codes: [] })).toThrow();
  });
});
