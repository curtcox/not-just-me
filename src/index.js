/**
 * The notjustme.us Worker entry point. Static assets in frontend/ are served before the Worker
 * runs; everything else goes to the router, where every route declares its access. The entry
 * module exports only handlers and Durable Object classes, because the Workers runtime rejects other
 * named exports.
 */
import { handle } from './router.js';
import { stubs } from './vault/stubs.js';
import { runReminders } from './vault/reminders.js';

export { SecretDO, CustodianDO, ReminderDO, UsageDO } from './vault/durable-objects.js';

export default {
  /**
   * @param {Request} request
   * @param {Record<string, any>} env
   * @param {{waitUntil: (p: Promise<unknown>) => void}} ctx
   */
  fetch: (request, env, ctx) => handle(request, env, { ctx }),
  /**
   * The hourly Cron Trigger (wrangler.toml): check-in reminders for dead man's switches (task W3).
   * @param {{scheduledTime: number}} event
   * @param {Record<string, any>} env
   * @param {{waitUntil: (p: Promise<unknown>) => void}} ctx
   */
  scheduled: (event, env, ctx) => {
    if (env.REMINDERS) ctx.waitUntil(runReminders(env, stubs(env), event.scheduledTime));
  },
};
