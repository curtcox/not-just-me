/** Stand-in for the `cloudflare:workers` module under Vitest: the DurableObject base class. */
export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}
