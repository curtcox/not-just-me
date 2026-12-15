#!/usr/bin/env node
/**
 * The fake tally (test-utils/fake-tally.js) over HTTP on this machine, for the smoke run and local
 * development: `wrangler dev --env local --var TALLY_ORIGIN:http://127.0.0.1:<port>
 * --var TALLY_KEY:tly_notjustme_test --var BILLING:on`. It holds no real money.
 */
import { createServer } from 'node:http';
import { fakeTally } from '../test-utils/fake-tally.js';

/** @param {{port: number, settle_count?: number}} options settle_count 1 settles every charge at once */
export async function startFakeTally({ port, settle_count }) {
  const tally = fakeTally({ settle_count });
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const response = await tally.fetch(new Request(`http://127.0.0.1:${port}${req.url}`, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }));
    res.writeHead(response.status, { 'content-type': 'application/json' });
    res.end(await response.text());
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { tally, close: () => new Promise((r) => server.close(r)) };
}
