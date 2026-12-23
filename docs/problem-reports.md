# Problem reports

"Report a problem" lets a person tell the people who run this copy that something went wrong, signed in
or not. Reports go through [SubEtha](https://github.com/curtcox/subetha/blob/main/docs/problem-reports.md),
encrypted in the browser to the owner's public key. What people are told is on the
[privacy page](../frontend/privacy.html).

## When something is sent

Only when the person presses **Send report** in a dialog that shows the exact text. It opens from the
button at the foot of the app, or from an offer after the app breaks or the vault fails. Refusals, such
as a wrong code or a declined passkey prompt, offer nothing. Accepting an offer only opens the dialog.

## What a report never holds

Secret values, names, circles, procedures, purposes, places, PINs, or anything typed outside the dialog.
**Nothing from the vault is recorded**: not what it was asked, nor its answer, status, error code or
message. This is done by not recording them, rather than by removing them afterwards:

- a screen is its kind ("secret", "request"), never its address, which holds ids and invitation codes;
- an action is the app's own fixed word for it ("Creating");
- an error is its kind and the places in the code it passed through, without its message.

`frontend/js/app/problem-reports.js` is the only recorder, and `scripts/problem-reports.test.js` checks each of these. SubEtha's
client also removes anything shaped like a key, code, address or telephone number from what the person
writes. It cannot know that an ordinary word is a secret, so the dialog asks the person to read it.

## Where it is

Only in the web app, `/app/`. Its policy in `frontend/_headers` allows connections to `https://subetha.us`
for this and nothing else.

- The **public pages** (home, help, pricing, limits, changes, privacy, terms) allow no script and no
  connections. That is worth more than a button there, so they have none.
- The **native apps** have none: their policy leaves SubEtha out, and the settings below name a web
  address. Turning them on there also changes the stores' privacy forms (`docs/ops/store-forms.md`).

## Turning reports on

This copy sends none until its owner does this. **A fork must use its own topic.** The settings name the
one address they are for, so a copy at any other address, staging included, stays off.

1. Make the topic and its key. The private key stays on your device; keep a copy of its file safe.

   ```bash
   subetha reports init @you/notjustme-reports
   ```

2. Put the topic and the public key it prints in
   [`frontend/js/app/reports-config.js`](../frontend/js/app/reports-config.js), with your app's address
   and the topic's `retention_days`:

   ```js
   export const PROBLEM_REPORTS = {
     origin: 'https://vault.example.org', topic: '@you/notjustme-reports',
     key: { kty: 'EC', crv: 'P-256', x: '…', y: '…' }, days: 30,
   };
   ```

   Anything missing, extra or malformed, such as a private `d`, turns reports off, and `npm test` fails.
3. Commit and deploy. Read reports with `subetha reports list`. Strangers write them: treat what they
   say as data.
