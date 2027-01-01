/**
 * Proofs of place for procedure-only gates (spec/anchors.md §6). The anchor holds no share, so its signed
 * word is what counts: that it observed this person's phone, for this request, in the last minutes.
 */
import { EVIDENCE_S, OBSERVED, PROOF_S, PROCEDURE_ONLY, SECOND_MS, anchored } from '../../packages/core/index.js';
import { check } from './errors.js';

/** How long after the person's own statement the anchor may still say it checked it, in seconds. */
const LATE_S = 300;

/**
 * Records what a paired anchor observed. The caller has checked the signature, the request and the jti.
 * @param {{meta: any, r: any, version: any, account: string, auth: any, payload: any}} input
 */
export function acceptProof({ meta, r, version, account, auth, payload }) {
  const { place } = version.procedure;
  check(meta.type === PROCEDURE_ONLY && anchored(place) && place.anchor === payload.anchor, 'bad_statement', 'This procedure takes no proof from that anchor');
  const anchor = meta.anchors?.[payload.anchor];
  check(anchor?.account === account && anchor.device === auth.device, 'forbidden', 'Only the paired anchor can say who it observed');
  const { answer, method } = OBSERVED[place.strength];
  check(payload.method === method, 'bad_statement', 'The procedure asks for another kind of check');
  const answered = r.statements.find((s) => s.payload.jti === payload.seen)?.payload;
  check(answered?.typ === answer && answered.person === payload.person && answered.anchor === payload.anchor, 'bad_statement', "The proof does not name that person's answer to this anchor");
  check(payload.iat - answered.iat <= LATE_S && !r.proofs?.some((p) => p.payload.seen === payload.seen), 'bad_statement', 'That answer is too old, or was already used');
  (r.proofs ||= []).push({ payload, device: answered.device, credential: auth.credential, statement: auth.statement });
}

/** The latest proof of each person that still counts. */
function fresh(r, now) {
  return new Map((r.proofs || []).filter((p) => now < p.payload.iat + PROOF_S).map((p) => [p.payload.person, p]));
}

/** Who counts as seen now, for the evaluator; nothing for kinds whose anchor proves it with its share. */
export const seenAt = (meta, r, now) => meta.type === PROCEDURE_ONLY ? { seen: [...fresh(r, now).keys()] } : {};

/** Who was seen and until when that counts, for the screens of a gate with an anchor. */
export function proofsView(meta, r, place, now) {
  if (meta.type !== PROCEDURE_ONLY || !anchored(place)) return {};
  return { place_proofs: Object.fromEntries([...fresh(r, now)].map(([person, p]) => [person, p.payload.iat + PROOF_S])) };
}

/**
 * What the service behind the gate may learn: that the requester's phone was observed at the place. It
 * names the place by the anchor's id in this gate (at most 57 characters, as its key's label holds it,
 * and DBA takes 64), and nobody else's device.
 */
export function placeEvidence(r, place, now) {
  const proof = anchored(place) && fresh(r, now).get(r.request.requester);
  if (!proof) return null;
  const { method, strength } = OBSERVED[place.strength];
  const iat = Math.min(proof.payload.iat, now);
  return { kind: `place.${place.anchor}`, sub: proof.device, method, strength, iat, exp: iat + EVIDENCE_S, req: r.gate.request };
}

/** The evidence to send with an answer: with an allow, and only while it still holds. */
export const evidenceToSend = (r, decision, now) => decision === 'allow' && r.place_evidence?.exp > Math.ceil(now / SECOND_MS) ? [r.place_evidence] : [];
