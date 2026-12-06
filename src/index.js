/**
 * The notjustme.us Worker entry point. Static assets in frontend/ are served before the Worker
 * runs; everything else goes to the router, where every route declares its access. The entry
 * module exports only handlers and Durable Object classes, because the Workers runtime rejects other
 * named exports.
 */
import { handle } from './router.js';

export { SecretDO, CustodianDO } from './vault/durable-objects.js';

export default {
  /**
   * @param {Request} request
   * @param {Record<string, any>} env
   * @param {{waitUntil: (p: Promise<unknown>) => void}} ctx
   */
  fetch: (request, env, ctx) => handle(request, env, { ctx }),
};
