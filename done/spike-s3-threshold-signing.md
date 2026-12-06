# Spike S3: threshold signing over general access structures

**Decision: GO for Ed25519**, with general access structures. Done 2026-12-06. The code is
`packages/core/src/threshold-sign.js`, with tests in `threshold-sign.test.js`.

## Question

Can a key that is *used in place* (D4) sign under a procedure such as "all of me, wife, brother, the
clock and the vault", or "any 2 of a, b and c, or both d and e", without the key ever being
assembled? And can anyone check the result with ordinary tools?

## Answer

Yes. The result is a **standard Ed25519 signature** that `ed25519.verify` (and any RFC 8032 verifier)
accepts.

FROST (RFC 9591) does the two-round Schnorr signing. Its own weighting is Lagrange interpolation over
signer identifiers, which covers flat thresholds only. The adapter:

1. Takes a qualified set S of the procedure's leaves. `coefficients` gives each signer its weight wᵢ,
   using the same deterministic choice as reconstruction.
2. Numbers the chosen signers 1…t, and lets λᵢ be their Lagrange coefficients at 0.
3. Each signer uses the **session share** s′ᵢ = wᵢ·sᵢ·λᵢ⁻¹. Then Σ λᵢ·s′ᵢ = Σ wᵢ·sᵢ = s, so FROST
   t-of-t over the session shares signs with s.

Weights and identifiers are public, so every signer computes its own session share, and nobody
learns anyone else's share. The coordinator, which can be the vault, scales each leaf's verifying
share the same way, so it checks every signature share and names a cheating signer. noble's
`aggregate` also refuses to output an invalid signature.

## What the tests show

- The owner's example (6 holders, `all`) produces a valid Ed25519 signature.
- In a nested structure, **every** qualified subset signs successfully, and unqualified subsets
  cannot open a session.
- A signer with a wrong share is identified by share verification, and aggregation refuses.

## Security notes

- A t-of-t FROST session over session shares has FROST's security. The session shares are derived
  from real shares by public scalars, so a coalition that does not satisfy the procedure learns
  nothing from them that it did not already have.
- Nonces are one-time. noble zeroes them after use and refuses reuse. Clients must never cache round-one
  state across requests.
- Verifying shares must come from the dealing's commitments, not from the signers themselves.
  `vss.js` does this for P-256 today; **phase 5 generalizes it to the Ed25519 group** (same code,
  different curve) so that keys used in place get the same verifiable dealing and re-sharing.

## Scope decisions for phase 5 (U2)

| Signature | Status |
|-----------|--------|
| Ed25519 (RFC 8032), general structures | **GO**: this spike |
| secp256k1 Schnorr (BIP 340) | Likely the same way (noble has the primitives, though no BIP 340 FROST helper); not tested |
| ECDSA (P-256, secp256k1) | **No-go for now.** Threshold ECDSA needs much heavier protocols. Users who need ECDSA must use reveal, or a decryption key instead. |

Shares of an Ed25519 key are elements of the Ed25519 group order, not the P-256 order. `sharing.js`
already takes the field as a parameter, and a secret's field is fixed when it is created.
