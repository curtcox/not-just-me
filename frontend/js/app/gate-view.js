/** Setup and approval details for a procedure-only DBA gate. */
import { GATE_ID } from '/lib/packages/core/gates.js';
import { h } from './dom.js';
import { api, signVersion, vaultOrigin } from './session.js';
import { procedureForm } from './procedure-form.js';
import { sealsFor } from './place.js';
import { act, route } from './main.js';

export async function gateBuilder(secret, witness, labels) {
  const path = `/secrets/${secret.id}`;
  const registration = await api('GET', `${path}/gate`);
  const url = `${vaultOrigin()}/api/v1${path}/gate/events`;
  const id = h('input#dba-gate-id', { required: true, pattern: GATE_ID.source, spellcheck: 'false', autocomplete: 'off' });
  const form = procedureForm(secret, witness, undefined, { labels });
  return h('form', { onsubmit: async (e) => {
    e.preventDefault();
    await act('Locking the procedure', async () => {
      const gate = id.value;
      const procedure = form.current();
      const place = form.placeDefinition();
      const signed = await signVersion({ secret: secret.id, version: 1, procedure, gate, person: secret.me });
      const place_seals = place ? await sealsFor(secret.id, place) : undefined;
      await api('POST', `${path}/versions`, { body: { gate, procedure, statement: signed.payload, place_seals }, statement: signed.jws });
    });
    route();
  } },
  h('p', null, 'Register this webhook URL and public key in your DBA account. Set the grant to deny on timeout and bind the service request to its HTTP body digest.'),
  h('label', { for: 'gate-url' }, 'Webhook URL'), h('input#gate-url', { readonly: true, value: url }),
  h('label', { for: 'gate-key' }, 'Webhook public key'), h('textarea#gate-key', { readonly: true, rows: 3 }, JSON.stringify(registration.public_jwk)),
  h('label', { for: 'dba-gate-id' }, 'Registered DBA gate ID'), id,
  form.nodes, h('button.primary', { type: 'submit' }, 'Lock the procedure'));
}

export function gateDetails(secret, view, mine) {
  const gate = view.gate;
  if (!gate) return null;
  const release = async () => {
    await act('Releasing the DBA decision', () => api('POST', `/secrets/${secret}/requests/${view.digest}/release`));
    route();
  };
  return h('section.gate-details', null,
    h('h2', null, 'Protected action'), h('p', null, `${gate.action} at ${gate.audience}`),
    h('p', null, `${gate.method} ${gate.origin}`),
    h('p', null, 'Body SHA-256 ', h('code', null, gate.body_sha256)),
    h('p', null, 'Action digest ', h('code', null, view.request.target)),
    view.state === 'released' ? h('p', null, 'The vault recorded its decision. DBA must receive the signed answer before its deadline.') : null,
    mine && view.state === 'ready' ? h('button.primary.big#release-gate', { onclick: release }, 'Allow this action through DBA') : null);
}
