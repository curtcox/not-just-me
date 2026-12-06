# Secret sharing over a procedure (`notjustme-sharing/1`)

**Draft** (STATUS S6). Implemented by `packages/core/src/sharing.js`.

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
