# The family drill

The phase 6 exit asks for a real drill: the family uses notjustme.us in production with secrets that
do not matter, and the result is written down here (STATUS FL3). It tests the people and their
devices as much as the code. Plan about an hour together, plus a weekday for the time window.

**Use only low-value secrets.** For example, a made-up PIN, the Wi-Fi password of a guest network,
or a test signing key. Nothing whose loss or exposure would matter. The family launch is for finding
what goes wrong.

## Before

- [ ] Production and the production witness are deployed (setup §2 steps 8–10), and the live page
      shows production `ok`.
- [ ] Your DBA account id is in the GitHub variable `FOUNDERS` (runbooks §7).
- [ ] Each person has a phone or computer with a current browser that supports passkeys with PRF
      (the app warns if not), and a devicebasedauth.org account.
- [ ] Decide who plays which part. The steps below use the owner's example: **me**, **wife** and
      **brother**, and the parents' house as the place.

## 1. Set up (together, about 20 minutes)

1. **Me:** sign in at https://notjustme.us/app/, set up an authenticator, and create a secret value
   called "Drill PIN".
2. **Me:** invite wife and brother. Give each their link yourself.
3. **Wife, brother:** open the link, sign in, set up an authenticator, accept.
4. **Me:** choose the procedure: *any two of me, wife, brother*, on weekdays 9:00–17:00 in your time
   zone (the time witness keeps this), with a one-hour wait that anyone can veto. Lock it with a
   made-up value. Write the value on paper and keep it out of sight, to check the reveal later.
5. **Everyone:** check that the secret's page says what you expect under "What it takes to use it".
   If anyone reads it differently, write that down: it is a finding.

## 2. Rehearse (about 10 minutes)

1. **Brother:** ask for a drill ("Drill only").
2. **Wife:** approve it. **Me:** approve it.
3. **Everyone:** open "Will it still open?" and check that each person proved they can open their
   piece.

## 3. Use it for real (spread over a day)

1. **Wife:** ask to use it, *outside* the weekday window if you can. The request should say it is
   waiting for the time.
2. **Me:** approve it. **Brother:** do nothing.
3. Once the window opens and the hour has passed, **wife** reveals the value. Compare it with the
   paper.
4. **Brother:** ask again, then **me:** veto it. It must not open.
5. **Everyone:** open "Activity" on the secret. Each of you writes down the latest entry it shows
   (`seq:hash`). They must match.

## 4. Optional: a key

Repeat steps 1–3 with a document safe, *generated together*: everyone adds their part, then add a
small text file and open it with a decrypt request. Then a signing key, signing the message
"drill".

## 5. Record

Copy the template below to the end of this file, fill it in, and commit it. Then add anything that
went wrong to the security review log (`docs/security/review-log.md`) or as a STATUS row, and mark
FL3 done if nothing is high severity.

```markdown
### Drill on <date>

- Production commit: <from the status site>
- People and devices: me (<device, browser>), wife (…), brother (…)
- Procedure as the app described it: <copy the lines>
- Rehearsal: <who proved their piece; anything odd>
- Reveal: requested at <time>, approved at <time>, revealed at <time>; value matched: yes/no
- Veto: worked yes/no
- Audit chain head: <seq:hash>, matched on every device: yes/no
- Keys (optional): <what was tried>
- What confused people: <…>
- Findings: <N numbers in the review log, STATUS rows>
```

## Public-user drills

Before the app stores, the web gate also needs one drill with people outside the family, using the
public site with open signup and a prepaid balance. Run the same steps, and record it under a
heading `### Public drill on <date>`.

## Drills

None yet.
