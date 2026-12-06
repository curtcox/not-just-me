# Spike S2: re-sharing without reconstruction

**Decision: GO.** Done 2026-12-06. The code is `packages/core/src/vss.js`, with tests in `vss.test.js`.

## Question

Can a structural procedure change, such as removing an approver or changing a threshold, move a
secret to a new access structure without anyone, the vault included, holding the whole key (master
plan §3.3)?

## Answer

Yes, for the nested-Shamir scheme in `spec/sharing.md`, because it is linear.

1. A set Q that satisfies the **current** tree agrees on the change. Each member l knows its weight
   wₗ (`coefficients`), and s = Σ wₗ·shareₗ.
2. Each member deals vₗ = wₗ·shareₗ over the **new** tree, and wraps each sub-share to the new leaf's
   key (`spec/keys.md`). No member ever holds s.
3. Each new leaf's share is the sum of the sub-shares it receives. Linearity makes these a sharing of
   s over the new tree.

**Verifiability.** Feldman commitments, generalized to the nested tree, make every step checkable:

- Every dealing publishes Aₘ = aₘ·G for each inner node's polynomial. A child's commitment Σ Aₘ·xᵐ
  must match its own A₀, which checks consistency, and each holder checks share·G against its
  commitment.
- A contribution must commit to wₗ·Cₗ, where Cₗ is computable from the **old** commitments. A
  dealer who shifts the secret, deals inconsistently, or sends a wrong sub-share is caught. This is
  tested.
- The new commitments are the point-wise sums of the contributions, and their root equals the old
  root s·G. So custodians can confirm that the same secret moved, without learning it.

## What the tests show

- Over a real change (remove Brother and add a 2-of-3 with Sister), every qualified set of the new
  tree recovers s, and no unqualified set does (exhaustive over subsets).
- Tampered contributions, wrong sub-shares and a quorum that does not satisfy the old tree are all
  rejected.

## Consequences for the plan

1. The disclosed "ceremony device" fallback in master plan §3.3 is **not needed**.
2. Every dealing publishes commitments, including s·G. That is safe under the discrete-log
   assumption. It also gives clients a check after a reveal (s′·G = S), so a corrupted
   reconstruction is detected instead of producing a wrong key.
3. **Old shares are not revoked by re-sharing.** If a qualified set of *old* holders kept their
   unwrapped old shares, they could still rebuild s. Honest devices keep no shares at all: shares exist
   only as wrapped copies at the vault, and those are deleted when the change activates. That leaves
   only people who deliberately saved an unwrapped share, and they would need an old qualified set of
   such people. Two mitigations:
   - **Data keys** (reveal and documents) are re-keyed at the next reveal anyway (§3.2), which ends
     the old shares' value completely. After removing a person, the app suggests a drill-reveal to
     force this.
   - **Use-in-place keys** cannot be re-keyed without changing the public key. Docs must say that
     removing a person reduces, but cannot cryptographically erase, what an old quorum that saved its
     shares could do.
4. Re-sharing needs every member of Q to act. It works asynchronously: contributions are posted to the
   vault as wrapped sub-shares, and the change activates when all of Q have posted and the D10 wait
   is over. The vault (holder `vault`) is always in Q, and contributes like any other holder.

## Not covered

- Proofs that wrapped sub-shares encrypt the committed values (a verifiable encryption proof). Today
  a recipient detects a bad sub-share only when it unwraps it, and can then name the dealer. That
  suffices for liveness: the change does not activate, and a different Q can retry.
- Performance on phones with 64 leaves. Each dealing is about one scalar multiplication per
  coefficient, so tens of milliseconds. To measure in phase 4.
