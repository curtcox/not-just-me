/**
 * One secret: custodians and invitations while it is being set up, the procedure builder with its
 * plain-language preview (R2.7), and once active, what it takes to use it and its requests.
 */
import { gateBuilder } from './gate-view.js';
import { PROCEDURE_ONLY } from '/lib/packages/core/gates.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { generateKeyPair } from '/lib/packages/core/hpke.js';
import { custodianName, h, show } from './dom.js';
import { api, commitVersion, getConfig, vaultOrigin } from './session.js';
import { saveRequestKey } from './store.js';
import { act, route } from './main.js';
import { pairForm } from './anchor-view.js';
import { procedureForm } from './procedure-form.js';
import { healPlace, placeOf, sealsFor } from './place.js';
import { generationBlock, keyBuilder, keySections } from './key-view.js';
import { activitySection } from './activity-view.js';
import { duressChooser, handoffBlock } from './roles-view.js';
import { consentBlock, keyLabels, withConsent } from './consent.js';

const STATES = { open: 'waiting for approvals', ready: 'approved', released: 'revealed', rehearsed: 'drill done', denied: 'denied', vetoed: 'vetoed', expired: 'expired', cancelled: 'cancelled' };

function inviteForm(secret, { observer = false } = {}) {
  const id = h('input#invite-id', { required: true, pattern: '[a-z0-9][a-z0-9_\\-]{0,63}', placeholder: 'wife' });
  const role = h('select#invite-role', null, h('option', { value: 'approver', selected: !observer, disabled: observer }, 'Person who can approve'), h('option', { value: 'observer', selected: observer }, 'Can only see activity'), !observer ? h('option', { value: 'agent' }, 'Software agent') : null);
  const name = h('input#invite-name', { required: true, maxlength: 80, placeholder: 'Their name' });
  const out = h('div.invite-result');
  return h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const invitation = { person: id.value, name: name.value, role: role.value };
    const { code } = await act('Inviting', () => api('POST', `/secrets/${secret.id}/invites`, { body: invitation }));
    out.replaceChildren(...invitationDetails(secret.id, invitation, code));
    id.value = '';
    name.value = '';
  } },
  h('h3', null, 'Invite someone'),
  h('label', { for: 'invite-id' }, 'Short id'), id,
  h('label', { for: 'invite-name' }, 'Name'), name,
  h('label', { for: 'invite-role' }, 'They'), role,
  h('button', { type: 'submit' }, 'Create invitation'), out);
}

function invitationDetails(secret, { person, name, role }, code) {
  if (role === 'agent') {
    return [
      h('p', null, `Give this one-use invitation to the operator of ${name}. After their agent accepts it, compare the device details with the operator before confirming.`),
      h('input.link', { readonly: true, value: JSON.stringify({ secret, code }), 'aria-label': `Agent invitation for ${person}` }),
    ];
  }
  const link = `${vaultOrigin()}/app/#/join/${secret}/${code}`;
  return [
    h('p', null, `Give this link to ${name} yourself, in person or by a message they expect. It works once.`),
    h('input.link', { readonly: true, value: link, 'aria-label': `Invitation link for ${person}` }),
  ];
}

function confirmAgent(secret, custodian) {
  const candidate = custodian.candidate;
  if (!candidate) return null;
  return h('div', null, h('p', null, `Compare these details with the operator of ${custodian.name} before confirming. DBA account ${candidate.account}, device ${candidate.device}, device-key thumbprint ${candidate.deviceKey}, receiving key ${candidate.key_id}.`),
    h('button', { onclick: async () => {
      await act('Confirming the agent', () => api('POST', `/secrets/${secret.id}/custodians/${custodian.id}/confirm-agent`, { body: candidate }));
      route();
    } }, `Confirm ${custodian.name}’s device`));
}

function builder(secret, witness, labels) {
  const form = procedureForm(secret, witness, undefined, { labels });
  const value = h('textarea#value', { required: true, rows: 3, maxlength: 4000, autocomplete: 'off', spellcheck: 'false' });
  return h('form', { onsubmit: async (e) => {
    e.preventDefault();
    await act('Locking the secret', async () => {
      const definition = form.placeDefinition();
      const placeSeals = definition ? await sealsFor(secret.id, definition) : undefined;
      const bytes = new TextEncoder().encode(value.value);
      const procedure = form.current();
      await withConsent(secret, procedure, () => commitVersion(`/secrets/${secret.id}/versions`, { secret: secret.id, version: 1, procedure, value: bytes, person: secret.me, placeSeals }));
      value.value = '';
    });
    route();
  } },
  form.nodes,
  h('label', { for: 'value' }, 'The secret (a PIN, a password, a short note)'), value,
  h('p.small', null, 'It is encrypted in this browser. The vault, devicebasedauth.org and every custodian hold only pieces of the key.'),
  h('button.primary', { type: 'submit' }, 'Lock it'));
}

/** Propose a change to the procedure in force (task L1). It is a request like any other. */
function changeForm(secret, witness, me, labels) {
  const form = procedureForm(secret, witness, secret.procedure, { openPlace: () => placeOf(secret, me), labels });
  const purpose = h('input#change-purpose', { required: true, maxlength: 500, placeholder: 'Add my brother' });
  const details = h('details.change', null, h('summary', null, 'Change what it takes'),
    h('form', { onsubmit: async (e) => {
      e.preventDefault();
      const eph = generateKeyPair();
      const view = await act('Proposing the change', async () => {
        const definition = form.placeDefinition();
        const seals = definition ? { place_seals: await sealsFor(secret.id, definition) } : {};
        const opened = await api('POST', `/secrets/${secret.id}/requests`, { body: { kind: 'change', purpose: purpose.value, ephemeral_key: bytesToHex(eph.publicKey), proposal: form.current(), ...seals } });
        await saveRequestKey(opened.digest, eph.secretKey);
        return opened;
      });
      location.hash = `#/s/${secret.id}/r/${view.digest}`;
    } },
    form.nodes,
    h('label', { for: 'change-purpose' }, 'Why? Everyone involved sees this.'), purpose,
    h('p.small', null, 'Nobody sees the secret to apply a change, unless a time witness or an anchor takes part: then it is shown to you in this browser for a moment, to lock it again under the new procedure.'),
    h('button.primary', { type: 'submit' }, 'Propose the change')));
  return details;
}

/** Path health from drills, and the people it depends on (R9.8, T5). */
function healthBlock(secret, names) {
  const hl = secret.health;
  if (!hl) return null;
  return h('section#health', null, h('h2', null, 'Will it still open?'),
    h('ul', null, hl.people.map((p) => h('li', null, `${names[p.person] || p.person}: `, p.proven_at ? `proved they can open their piece on ${new Date(p.proven_at).toLocaleDateString()}` : 'not proved in a drill yet'))),
    h('p', null, hl.proven_paths ? 'The people who proved it could open the secret together.' : 'Run a drill: the people proved so far could not open it on their own.'),
    hl.depends_on.length ? h('p.warn', null, `Nobody can open this without ${hl.depends_on.map((p) => names[p] || p).join(' and ')}. Consider another way in, in case they cannot act.`) : null);
}

/** For the person a dead man's switch watches: say they are well. */
function checkInBlock(secret) {
  if (secret.procedure?.liveness?.person !== secret.me) return null;
  return h('div.checkin', null,
    h('p', null, `This secret can be used if you do not check in for ${secret.procedure.liveness.after_days} days.`, secret.checked_in_at ? ` You last checked in on ${new Date(secret.checked_in_at).toLocaleDateString()}.` : ''),
    h('button#check-in', { onclick: async () => { await act('Checking in', () => api('POST', `/secrets/${secret.id}/checkin`)); route(); } }, "I'm well: check in"));
}

/** While new requests wait for more use to be paid for, any custodian may pay for it (^custodian-pays). */
function moreUseBlock(secret) {
  if (!secret.more_use) return null;
  const price = `$${(secret.more_use.price / 1e6).toFixed(2)}`;
  return h('div#more-use', null,
    h('p.warn', null, `This secret was used more than its year covers, and ${secret.owner ? 'your' : "its owner's"} balance does not pay for more. Open requests still work; new ones wait until someone pays.`),
    secret.owner ? null : h('p.small', null, 'Paying gives you nothing else: no more say over the secret, and nothing more to see.'),
    h('button#pay-use', { onclick: async () => { await act('Paying', () => api('POST', `/secrets/${secret.id}/use`)); route(); } }, `Pay ${price} from my balance for more use`));
}

function askForm(secret) {
  const key = secret.type !== 'value';
  const purpose = h('input#purpose', { required: true, maxlength: 500, placeholder: key ? 'Yearly drill' : 'Pay the property tax' });
  const drill = h('input#drill', { type: 'checkbox', checked: key, disabled: key });
  const other = h('select#other-kind', null, h('option', { value: '' }, key ? 'Drill' : 'Use it'), key ? null : h('option', { value: 'rotate' }, 'Replace it with a new value'), h('option', { value: 'destroy' }, 'Destroy it for good'));
  return h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const eph = generateKeyPair();
    const view = await act('Asking', async () => {
      const kind = other.value || (drill.checked ? 'drill' : 'reveal');
      const opened = await api('POST', `/secrets/${secret.id}/requests`, { body: { kind, purpose: purpose.value, ephemeral_key: bytesToHex(eph.publicKey) } });
      await saveRequestKey(opened.digest, eph.secretKey);
      return opened;
    });
    location.hash = `#/s/${secret.id}/r/${view.digest}`;
  } },
  h('h3', null, key ? 'Drill or destroy' : 'Ask to use it'),
  h('label', { for: 'purpose' }, 'What for? Everyone who approves sees this.'), purpose,
  h('label.check', { for: 'drill' }, drill, ' Drill only: check the approvals, reveal nothing'),
  h('label', { for: 'other-kind' }, 'What to do'), other,
  h('p.small', null, 'Replacing the value needs the same approvals as using it. Destroying waits a week, everyone is told, and anyone can stop it.'),
  h('button.primary', { type: 'submit' }, 'Ask'));
}

async function setupForms(secret) {
  if (!['value', PROCEDURE_ONLY].includes(secret.type)) return [inviteForm(secret), keyBuilder(secret, procedureForm(secret, null))];
  const witness = (await getConfig()).witnesses?.[0]?.id;
  const labels = await keyLabels(secret.id).catch(() => ({}));
  if (secret.type === PROCEDURE_ONLY) return [inviteForm(secret), pairForm(secret), await gateBuilder(secret, witness, labels)];
  return [inviteForm(secret), pairForm(secret), builder(secret, witness, labels)];
}

function useForms(secret, names) {
  if (secret.type !== PROCEDURE_ONLY) return [healthBlock(secret, names), askForm(secret)];
  if (!secret.owner || secret.procedure.time) return null;
  return h('button.danger', { onclick: async () => {
    if (!confirm('Start the wait to destroy this approval gate?')) return;
    const eph = generateKeyPair();
    const view = await act('Requesting destruction', () => api('POST', `/secrets/${secret.id}/requests`, { body: { kind: 'destroy', purpose: 'Destroy this approval gate', ephemeral_key: bytesToHex(eph.publicKey) } }));
    location.hash = `#/s/${secret.id}/r/${view.digest}`;
  } }, 'Request destruction');
}

/** @param {string} id @param {any} me */
export async function secretView(id, me) {
  const secret = await api('GET', `/secrets/${id}`);
  const named = JSON.stringify(secret.procedure || {});
  const removable = (c) => secret.owner && c.id !== secret.me && !named.includes(`"${c.id}"`);
  const people = h('ul', null, secret.custodians.map((c) => h('li', null, custodianName(c), c.id === secret.me ? ' (you)' : '', c.joined ? '' : ' (invited)', c.role === 'observer' ? ' (sees activity only)' : '', confirmAgent(secret, c),
    (secret.status === 'active' || c.role === 'agent') && removable(c) ? [' ', h('button.danger', { 'aria-label': `Stop ${c.name} seeing this`, onclick: async () => {
      if (!confirm(`Stop ${c.name} seeing this secret? It takes effect at once.`)) return;
      await act('Removing', () => api('POST', `/secrets/${secret.id}/custodians/${c.id}/remove`));
      route();
    } }, 'Remove')] : null)));
  if (secret.status === 'destroyed') {
    return show(h('h1', { tabindex: -1 }, secret.label), h('p.badge', null, 'Destroyed'), h('p', null, 'This secret was destroyed. Nobody can use it again. Its records are deleted two years after it was destroyed.'));
  }
  if (secret.status === 'draft') {
    const setup = secret.owner && !secret.generating ? await setupForms(secret) : null;
    return show(
      h('h1', { tabindex: -1 }, secret.label), h('p.badge', null, 'Setting up'),
      h('h2', null, 'Custodians'), people, consentBlock(secret),
      secret.generating ? generationBlock(secret) : secret.owner ? setup : h('p', null, 'The owner is still choosing who must approve.'),
    );
  }
  const { requests } = await api('GET', `/secrets/${id}/requests`);
  const names = Object.fromEntries(secret.custodians.map((c) => [c.id, custodianName(c)]));
  // Seal the place to anyone's key that has no copy yet, if this device keeps it (R5.4).
  healPlace(secret).catch(() => {});
  return show(
    h('h1', { tabindex: -1 }, secret.label),
    h('h2', null, 'What it takes to use it'), h('ul.preview', null, secret.description.map((line) => h('li', null, line))),
    h('h2', null, 'Custodians'), people, consentBlock(secret),
    secret.use?.used > secret.use?.included / 2 ? h('p.small#use', null, `This secret has used ${Math.round((100 * secret.use.used) / secret.use.included)}% of what its year covers. Past that, your balance pays for more.`) : null,
    secret.owner ? h('details', null, h('summary', null, 'Let someone see activity'), inviteForm(secret, { observer: true })) : null,
    !['value', PROCEDURE_ONLY].includes(secret.type) ? await keySections(secret) : null,
    checkInBlock(secret),
    moreUseBlock(secret),
    useForms(secret, names),
    handoffBlock(secret, requests.some((r) => r.kind === 'change' && ['open', 'ready'].includes(r.state))),
    duressChooser(secret),
    secret.custodians.some((c) => c.id === secret.me) && !requests.some((r) => r.kind === 'change' && ['open', 'ready'].includes(r.state)) ? changeForm(secret, ['value', PROCEDURE_ONLY].includes(secret.type) ? (await getConfig()).witnesses?.[0]?.id : null, me, await keyLabels(secret.id).catch(() => ({}))) : null,
    h('h2', null, 'Requests'),
    requests.length
      ? h('ul.cards', null, requests.map((r) => h('li', null,
        h('a', { href: `#/s/${id}/r/${r.digest}` }, `${names[r.requester] || r.requester}: ${r.kind === 'change' ? 'Change: ' : ''}${r.purpose}`), ' ',
        h('span.badge', { dataset: { state: r.state } }, r.kind === 'change' && r.state === 'released' ? 'applied' : STATES[r.state] || r.state),
        r.state === 'open' && r.requester !== secret.me && !r.my_answer ? h('strong', null, ' Needs your answer') : null)))
      : h('p', null, 'No requests yet.'),
    await activitySection(secret, names),
    h('p.small', null, `You are signed in as ${me.name}.`),
  );
}
