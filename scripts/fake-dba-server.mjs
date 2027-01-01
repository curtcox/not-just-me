#!/usr/bin/env node
/**
 * A fake devicebasedauth.org issuer over HTTP, for local development and end-to-end tests only. It
 * serves the JWKS and status list a verifier reads, takes gate answers, and has test endpoints:
 *   POST /test/enroll {account, jwk}  -> {id, credential} for that device key
 *   POST /test/revoke {idx}           -> revokes that credential
 *   POST /test/gate {event}           -> {jws}: the event signed as a gate webhook message
 *   POST /test/gate-answers {name}    -> {answers}: what came to the callback …/gate-links/<name>/callback
 * Run `wrangler dev --env local --var DBA_ISSUER:http://127.0.0.1:<port>` against it.
 *
 *   node scripts/fake-dba-server.mjs [--port 8791] [--audience localhost] [--namespace notjustme-local]
 */
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { fakeDba } from '../test-utils/fake-dba.js';

/**
 * Starts the server. Resolves once it listens.
 * @param {{port?: number, audience?: string, namespace?: string}} [options]
 */
export async function startFakeDba({ port = 8791, audience = 'localhost', namespace = 'notjustme-local' } = {}) {
  const issuer = `http://127.0.0.1:${port}`;
  const dba = await fakeDba({ issuer, audience, namespace });
  const answers = new Map();
  const server = createServer(async (req, res) => {
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'content-type': type });
      res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    try {
      if (req.method === 'POST' && req.url.startsWith('/test/')) {
        let text = '';
        for await (const chunk of req) text += chunk;
        const body = JSON.parse(text || '{}');
        if (req.url === '/test/enroll') return send(200, await dba.enrollKey(String(body.account), body.jwk, { requestedBy: body.requestedBy }));
        if (req.url === '/test/revoke') return send(200, { ok: true, revoked: dba.revoke(Number(body.idx)) ?? body.idx });
        if (req.url === '/test/gate') return send(200, { jws: await dba.gateEvent(body.event) });
        if (req.url === '/test/gate-answers') return send(200, { answers: answers.get(body.name) || [] });
        return send(404, { error: 'not found' });
      }
      const callback = req.method === 'POST' && /^\/api\/v1\/gate-links\/([\w-]+)\/callback$/.exec(req.url);
      if (callback) {
        let jws = '';
        for await (const chunk of req) jws += chunk;
        answers.set(callback[1], [...(answers.get(callback[1]) || []), jws]);
        return send(200, { ok: true });
      }
      const response = await dba.fetch(`${issuer}${req.url}`);
      send(response.status, Buffer.from(await response.arrayBuffer()), response.headers.get('content-type') || 'text/plain');
    } catch (error) {
      send(500, { error: error.message });
    }
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { issuer, dba, server, close: () => new Promise((r) => server.close(r)) };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : fallback;
  };
  const { issuer } = await startFakeDba({ port: Number(arg('port', 8791)), audience: arg('audience', 'localhost'), namespace: arg('namespace', 'notjustme-local') });
  console.log(`Fake DBA issuer at ${issuer}`);
}
