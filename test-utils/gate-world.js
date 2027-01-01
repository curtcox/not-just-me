/** A procedure-only gate in the test vault, with real signed webhook messages and answers. */
import { expect } from 'vitest';
import { digestOf, versionDocument } from '../packages/core/index.js';
import { decodeJws, verifyJws } from '../vendor/dba-verify/src/index.js';
import { deliverGateAnswers } from '../src/vault/gate-requests.js';
import { world } from './vault-world.js';

export const GATE = 'gate_ABCDEFGHIJKLMNOP';
export const CALLBACK = 'https://dba.test/api/v1/gate-links/closed-over-request/callback';
export const ISSUER = 'https://dba.test';
export const BODY = 'A'.repeat(43);
export const procedure = { format: 'notjustme-procedure/1', id: 'gate', require: { person: 'wife' } };

export async function signedVersion(w, path, id, selected, version = 1, gate = GATE) {
  const { me } = w.p;
  const { custodians, agents } = (await me.call('GET', `${path}/keys`)).body;
  const doc = versionDocument({ secret: id, version, gate, procedure: selected, custodians, agents });
  return { typ: 'notjustme-version/1', person: 'me', aud: 'notjustme.us', device: me.device.id, request: digestOf(doc), iat: w.now(), jti: crypto.randomUUID() };
}

/**
 * A locked approval gate: Me owns it, Wife and Brother are custodians.
 * @param {any} [selected] its procedure
 * @param {(w: any, id: string) => Promise<any>} [prepare] runs on the draft, such as to pair an anchor
 */
export async function gateWorld(selected = procedure, prepare = undefined) {
  const w = await world();
  const { me, wife, brother } = w.p;
  const { body: { id } } = await me.call('POST', '/api/v1/secrets', { body: { person: 'me', label: 'Deploy widget', type: 'procedure-only' } });
  const path = `/api/v1/secrets/${id}`;
  for (const [person, who] of [['wife', wife], ['brother', brother]]) {
    const { body: { code } } = await me.call('POST', `${path}/invites`, { body: { person, name: person } });
    expect((await who.call('POST', '/api/v1/invites/accept', { body: { secret: id, code } })).status).toBe(200);
  }
  const prepared = await prepare?.(w, id);
  const keys = (await me.call('GET', `${path}/gate`)).body;
  const statement = await signedVersion(w, path, id, selected);
  const version = await me.call('POST', `${path}/versions`, { body: { procedure: selected, gate: GATE, statement }, statement });
  expect(version, JSON.stringify(version.body)).toMatchObject({ status: 200, body: { status: 'active', my_shares: [] } });
  const url = `https://notjustme.us${path}/gate/events`;
  const http = { method: 'POST', url: 'https://deploy.example/api/run?project=widget', body_sha256: BODY };
  const event = { aud: url, type: 'gate.request', account: me.account, gate: GATE, request: 'gtr_ABCDEFGHIJKLMNOP', entry: 0,
    device: { id: me.device.id, name: 'Laptop' }, audience: 'deploy.example', action: 'deploy:run', resource: 'widget',
    on_timeout: 'deny', number: '42', callback: CALLBACK, iat: w.now(), exp: w.now() + 4 * 86400, http };
  const sendJws = async (jws) => {
    const response = await w.transport(new Request(url, { method: 'POST', body: jws, headers: { 'content-type': 'application/jwt' } }));
    return { status: response.status, body: await response.json() };
  };
  const send = async (fields) => sendJws(await w.dba.gateEvent({ ...event, jti: crypto.randomUUID(), ...fields }));
  const requests = async () => (await w.p.wife.call('GET', `${path}/requests`)).body.requests;
  const open = async () => {
    expect(await send()).toMatchObject({ status: 202, body: { pending: true } });
    return (await requests())[0].digest;
  };
  const view = async (digest) => (await w.p.wife.call('GET', `${path}/requests/${digest}`)).body;
  const answer = (digest, vote = 'approve') => w.statement(w.p.wife, id, digest, { typ: 'notjustme-answer/1', person: 'wife', answer: vote });
  const release = (digest) => w.p.me.call('POST', `${path}/requests/${digest}/release`);
  const deliveries = [];
  const deliver = (status = 200) => deliverGateAnswers(w.deps.secret(id), { issuer: ISSUER, fetcher: async (target, init) => {
    expect(target).toBe(CALLBACK);
    expect(init.redirect).toBe('manual');
    expect(await verifyJws(init.body, keys.public_jwk)).toBeTruthy();
    const { header, payload } = decodeJws(init.body);
    expect(header.typ).toBe('dba-gate-answer+jwt');
    deliveries.push(payload);
    return new Response(null, { status });
  } });
  return { w, id, path, prepared, keys, event, sendJws, send, requests, open, view, answer, release, deliveries, deliver };
}
