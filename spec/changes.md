# Change classification (R7.6)

**Draft** (STATUS S6). Implemented by `packages/core/src/changes.js`. This table is published to
custodians (phase 7: on notjustme.us).

Every edit to a procedure is compared with the version it replaces, and classified:

- **Strengthening** takes effect at once (within P4: a custodian alone may strengthen only their own
  part).
- **Weakening** is held as a pending change. It needs approval under the current version, an
  announcement to every custodian, and a **7-day** wait during which any custodian can veto (D10).
- **Weakening that removes a person** waits **30 days** instead. It is approved by the remaining
  custodians, and the person being removed is told, can contest, but cannot veto alone (D10).
- **Neutral** changes, such as the label or the same rule written another way, take effect at once.

A change that both strengthens and weakens is **weakening**. When the classifier cannot decide
exactly, it says **weakening**. A secret may fix longer waits for its whole life (R7.5), never shorter.

## People (`require`)

Compared by **meaning**, not by shape: for every set of people, does it satisfy the old version, and
the new? This is exact up to 16 distinct people. Above that, any change to `require` counts as
weakening.

| Change | Class |
|--------|-------|
| Add a required approver, raise a threshold, remove an alternative | Strengthening |
| Remove an approver | Weakening, 30 days |
| Lower a threshold, add an alternative path | Weakening |
| Replace one approver with another | Weakening, 30 days (it removes someone) |
| Same rule, different shape (`threshold 3 of 3` vs `all`) | Neutral |

## A person's factors

Compared by authenticator, in the same way.

| Change | Class |
|--------|-------|
| Add factors, or require more of them | Strengthening |
| Drop factors, or accept fewer (P3: a person's own gates belong to every custodian) | Weakening |

## Time

| Change | Class |
|--------|-------|
| Add a time condition; narrow windows; add closed dates; later `not_before`; earlier `not_after`; apply windows to each approval | Strengthening |
| Remove the time condition; any minute newly allowed; remove closed dates; earlier or removed `not_before`; later or removed `not_after`; windows apply to the release only | Weakening |
| Change the witness or the time zone | Weakening (it changes whom custodians trust) |

## Place

| Change | Class |
|--------|-------|
| Add a place; weak → witnessed; `who` → `everyone`; a weak area that lies inside the old one | Strengthening |
| Remove the place; witnessed → weak; change the anchor; any other change of `who`; a weak area reaching outside the old one | Weakening |

## Other conditions

| Change | Class |
|--------|-------|
| Longer minimum wait; veto enabled; add a rate limit or allow fewer uses; require a purpose; stop counting the requester's own approval | Strengthening |
| Shorter wait; veto disabled; remove a rate limit or allow more uses; purpose optional; count the requester's own approval | Weakening |
