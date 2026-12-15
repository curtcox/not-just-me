# Change classification (R7.6)

**Draft** (task S6). Implemented by `packages/core/src/changes.js`. This table is published to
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

The tables below are §1. §2 says how a change is proposed, judged and applied.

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
| Add a place; weak → witnessed; `who` → `everyone`; a weak area whose cells are all among the old ones (spec/procedure.md §3.1), fewer of them; a smaller radius | Strengthening |
| Remove the place; witnessed → weak; change the anchor; any other change of `who`; a weak area with any cell not among the old ones (a moved area, a wider one, or one under a new salt); a larger radius | Weakening |

## Other conditions

| Change | Class |
|--------|-------|
| Longer minimum wait; veto enabled; add a rate limit or allow fewer uses; require a purpose; stop counting the requester's own approval | Strengthening |
| Shorter wait; veto disabled; remove a rate limit or allow more uses; purpose optional; count the requester's own approval | Weakening |

## 2. Making a change

Implemented by `changeRules` in `packages/core/src/changes.js`, and used by both the vault
(`src/vault/changes.js`) and the time witness.

1. **Proposal.** A custodian opens a request of kind `change` (spec/requests.md) carrying the proposed
   procedure. The request records `proposal`, the digest of that procedure, so every statement about
   the request is about exactly that procedure. The vault refuses, before anyone is asked:
   - `change_pending` when another change is still open: one change at a time (R7.8), so two changes
     cannot combine into one nobody approved;
   - `no_change` when the proposal is the procedure in force;
   - `not_custodian`, `unknown_anchor`, `unknown_witness` when it names people, anchors or witnesses
     the secret does not have (people are added by invitation first);
   - `would_lose_secret` when the holders that remain cannot recover the value under the current
     version, so applying the change could never succeed.
2. **Judging.** The request is judged like a use (spec/requests.md), under the **current** version,
   with these changes:
   - the proposer's proposal counts as their approval, as of the request's opening. Otherwise "all of
     us" could never change: P1 is about uses, not changes;
   - the wait is the longest of the current version's wait and the class's: 7 days for weakening, 30
     when a person is removed, none otherwise. During a weakening's wait any custodian can veto;
   - when people are removed, the approvals needed are the **proposed** rule's, so the remaining
     custodians decide, and a removed person's veto does not count (D10). They are still told and
     can contest the change with the others;
   - opening the request announces it to every custodian (R7.3).
3. **Applying.** Once the request is `ready`, the proposer adds their own shares, releases, recovers
   the value in their browser and deals it under the proposal as version `n + 1`. The vault accepts
   that version only if its procedure's digest is the request's `proposal` (`not_the_proposal`
   otherwise), within an hour of the release, and only while version `n` is still current. The
   time witness accepts it on the same terms (spec/witness.md §4).

When neither procedure has a time witness or an anchor, the change is **re-shared** instead
(spec/sharing.md §6): approvers contribute their shares dealt over the proposal, the vault combines
them into version `n + 1`, and nobody sees the value. Otherwise applying the change shows the value
to the proposer's browser, as a reveal would.

## 5. Role hand-off (R3.11, T15, task PL3)

Implemented in `src/vault/handoff.js`, with `replacePerson` in `packages/core/src/procedure.js`.
Tested in `src/vault/duress-flow.test.js`.

An approver hands their role to another custodian for a while (a holiday, a hospital stay) with a
change request that carries `handoff: {from, to, until}` (seconds). The request's digest covers it.
The vault accepts it only if:

1. `from` is the proposer and is named in the procedure. Nobody hands off someone else's role.
2. `to` has joined as an approver and is **not** named in the procedure or its dead man's switch, so
   no one ever holds two roles (T15).
3. The proposal is exactly the current procedure with `from` replaced by `to` wherever a person is
   named.
4. `until` is between a day and 180 days ahead.

It is judged like any change (§2). Removing a person makes it weakening, so it is announced, waits
**7 days** and can be vetoed (D10). The usual 30-day removal wait does not apply: the person removed
is the proposer, who consents. The proposer contributes their own shares when the change is
re-shared, so the usual check that the remaining holders could open the secret without them does not
apply either. A time witness that judges the change applies its own rules, which may wait longer.

Once applied, the secret's view shows `handoff`. Handing the role back is a hand-off the other way
(`from` the current holder, `to` the original one, any `until`), and it ends the hand-off. The app
offers it to the holder, and says when `until` has passed. Nothing happens on its own at `until`:
moving shares needs the holders.
