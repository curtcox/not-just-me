/**
 * Handlers for a person's notice address (task V3, src/vault/person-email.js): add one, confirm it
 * with the code emailed to it, or remove it.
 */
import { check } from './errors.js';
import { cleanEmailAddress, emailConfigured, sendEmail } from './email.js';

export const EMAIL_HANDLERS = {
  'me-email-add': async ({ auth, body, deps, env }) => {
    check(emailConfigured(env), 503, 'not_configured', 'Notices by email are not available here yet');
    const address = cleanEmailAddress(body?.address);
    check(address, 400, 'bad_address', 'That is not an email address');
    const { code } = await deps.person(auth.account).startEmail(auth.account, address, Date.now());
    const sent = await sendEmail(env, {
      to: address,
      subject: `Your Not Just Me code: ${code}`,
      text: `Type this code into Not Just Me to get notices at this address: ${code}\n\nIt works for an hour. If you did not ask for it, ignore this email: nothing is sent here unless the code is typed in.`,
    });
    check(sent.ok, 502, 'email_failed', 'The email could not be sent. Check the address, then try again.');
    return { pending: address };
  },
  'me-email-confirm': async ({ auth, body, deps }) => deps.person(auth.account).confirmEmail(auth.account, body?.code, Date.now()),
  'me-email-remove': async ({ auth, deps }) => deps.person(auth.account).removeEmail(auth.account),
};
