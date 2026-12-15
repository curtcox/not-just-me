# Secret sharing over a procedure (`notjustme-sharing/1`)

**Draft** (task S6). Implemented by `packages/core/src/sharing.js`.

## 1. Field

Shares are elements of GF(n), where n is the order of the P-256 group:

```
n = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551
```

Choosing the P-256 order lets a share double as a P-256 scalar for threshold decryption (master plan
§3.2). A data key is a field element. Its 32-byte big-endian encoding is the input to HKDF for content
encryption (`spec/content.md`, to come). Values are encoded as 32 bytes, big-endian.

## 2. Tree

The input is the procedure's **effective tree** (`spec/procedure.md` §4) in normalized form: every
inner node is "k of its n children" (`all` is n of n, `any` is 1 of n), and every leaf names a holder
and a receiving key. Paths identify leaves: the root is `r`, and child i (counted from 0) of the node
at path `p` is `p.i`.

## 3. Dealing

To share value `s` at a node with threshold k and children c₀ … cₙ₋₁:

1. Choose a₁ … aₖ₋₁ uniformly from GF(n). Let f(x) = s + a₁x + … + aₖ₋₁xᵏ⁻¹.
2. Child cᵢ receives f(i + 1), and shares it recursively.

A leaf's value is its **share**. Randomness comes from the platform's CSPRNG: 64 bytes reduced
modulo n.

## 4. Reconstruction and coefficients

Given the shares of some leaves, walk the tree. At each node, take the **first k children (by index)
that can be rebuilt**, and combine their values with Lagrange coefficients at 0 for the points
x = i + 1. If fewer than k can be rebuilt, the node fails.

Because every step is linear, the secret equals Σ wₗ · shareₗ over the chosen leaves, where wₗ is the
product of the Lagrange coefficients on the path to leaf l. These **coefficients** are what holders
use to combine partial results "in the exponent": for threshold decryption, each holder returns
shareₗ · R, and the requester computes Σ wₗ · (shareₗ · R) = s · R. The choice rule is fixed, so
every implementation picks the same leaves and weights from the same set (the vectors check this).

## 5. Properties (tested)

- **Correctness:** every set of leaves that satisfies the tree rebuilds s. This is checked over 200
  random trees and every subset of their leaves.
- **Perfect secrecy:** for every set of leaves that does not satisfy the tree, the joint
  distribution of its shares is independent of s. This is checked by exhaustive enumeration of all
  randomness over GF(11) for four tree shapes.
- **One holder counts once** is enforced earlier, by procedure validation (`spec/procedure.md` §2).
  Without it, a holder at two leaves could satisfy two children.

## 6. Re-sharing (task L2)

A change of procedure (spec/changes.md §2) moves the data key to the new procedure without anyone
rebuilding it. Implemented by `packages/core/src/reshare.js`, from spike S2.

1. **Contributions.** Each holder who approves the change deals its own share sₗ over the new
   procedure's effective tree, as a dealing of version `n + 1`: Feldman commitments Cₗ, and a part for
   every receiving key of every new leaf, wrapped as in spec/keys.md §3 with receiving-key label
   `<key><<from>` (the leaf's key, `<`, the old leaf path), so parts cannot be swapped between
   contributors. It sends them as a `notjustme-contribution/1` statement
   `{ holder, contributions: [{ from, commitments, shares }] }`. Contributions are unweighted, so a
   holder contributes as it approves, before anyone knows which holders will be used. The vault
   checks that each contribution is one consistent dealing whose root is the old commitment to sₗ
   (spec/keys.md §6), and keeps it. An anchor contributes its place share from its own device, as it
   would release it, once everyone who must be at the place has shown a code; its contribution is the
   proof of place for the change.
2. **Applying.** Once the change is ready, the proposer contributes too and asks the vault to apply
   it. If the procedure in force has a time witness, the vault asks it to contribute
   (spec/witness.md §4), which it does only once its own judgement says the change is ready. The
   vault adds its own contribution and takes the contributions of holders who count (those
   approving, the proposer, the anchor and the witness). It computes the weights wₗ of the first set Q of them that satisfies
   the old tree (§4). Each new share is stored as its parts with their weights, and new leaf j's share
   is `Σ wₗ·sₗⱼ`. The new commitments are `Σ wₗ·Cₗ`. The vault opens its own parts, checks the sum,
   and keeps it as one wrapped share.
3. **Result.** Version `n + 1` keeps the ciphertext, the fingerprint and `value_version`, the version
   whose dealing encrypted the value (its associated data names that version). Every earlier
   version's shares are deleted, so a removed holder's old share opens nothing. Nobody sees the value,
   so `release` refuses every change (`reshare_instead`). If the proposal names a time witness, the
   proposer signs the version document of version `n + 1` (spec/witness.md §1) on the apply call,
   and the witness accepts it before the vault stores it.

Holders open a re-shared share by unwrapping each part and summing with the weights, and check the sum
against the new commitments before releasing it. The vault sends the witness its share as stored,
dealt (`wrapped`) or re-shared (`parts`).
