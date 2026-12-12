// Synthetic platform for HTTP contract tests and browser tests. Nothing leaves loopback.
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

const token = () => randomBytes(32).toString('base64url');
const user = (subject, displayName) => ({
  issuer: 'fixture',
  tenant: 'campus',
  subject,
  displayName,
  quotaMB: /** @type {number | undefined} */ (undefined),
  model: /** @type {string | null} */ ('fixture-model'),
});

export async function startHost() {
  /** @type {{path: string, headers: import('node:http').IncomingHttpHeaders, body: Record<string, unknown>}[]} */
  const calls = [];
  const secret = token();
  const codes = new Map();
  const sessions = new Map();
  const server = createServer(async (req, res) => {
    function reply(status, data = { error: 'private platform detail' }) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    }
    if (req.method === 'GET') {
      const url = new URL(req.url, 'http://127.0.0.1');
      const params = url.searchParams;
      const redirect = params.get('redirect_uri');
      const challenge = params.get('code_challenge');
      if (
        url.pathname !== '/authorize' ||
        params.get('response_type') !== 'code' ||
        params.get('client_id') !== 'paperalong' ||
        params.get('code_challenge_method') !== 'S256' ||
        !params.get('state') ||
        !/^[a-zA-Z0-9_-]{43}$/u.test(challenge) ||
        !/^http:\/\/127\.0\.0\.1:\d+\/api\/auth\/callback$/u.test(redirect)
      )
        return reply(400);
      const code = token();
      codes.set(code, { redirect, challenge, user: host.user });
      const callback = new URL(redirect);
      callback.searchParams.set('state', params.get('state'));
      callback.searchParams.set('code', code);
      res.writeHead(302, { Location: callback.href });
      return res.end();
    }
    if (
      req.method !== 'POST' ||
      req.headers.authorization !== 'Bearer ' + secret ||
      !req.headers['content-type']?.startsWith('application/json')
    )
      return reply(403);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return reply(400);
    }
    if (!body || typeof body !== 'object') return reply(400);
    const path = req.url;
    host.calls.push({ path, body, headers: req.headers });
    if (host.status[path]) return reply(host.status[path]);
    if (path === '/v1/exchange') {
      const grant = codes.get(body.code);
      codes.delete(body.code);
      if (
        !grant ||
        grant.redirect !== body.redirect_uri ||
        body.client_id !== 'paperalong' ||
        !/^[a-zA-Z0-9._~-]{43,128}$/u.test(body.code_verifier) ||
        grant.challenge !== createHash('sha256').update(body.code_verifier).digest('base64url')
      )
        return reply(400);
      const session = token();
      sessions.set(session, grant.user);
      return reply(200, { session, expiresIn: 3600 });
    }
    const account = host.users[sessions.get(body.session)];
    if (!account) return reply(401);
    if (path === '/v1/session') return reply(200, account);
    if (path === '/v1/logout') {
      sessions.delete(body.session);
      return reply(200, {});
    }
    if (path === '/v1/complete') {
      if (
        ['issuer', 'tenant', 'subject', 'model'].some((key) => body[key] !== account[key]) ||
        !account.model ||
        !['assist', 'research'].includes(body.operation) ||
        body.stream !== false ||
        !Array.isArray(body.messages) ||
        !body.requestId
      )
        return reply(400);
      return reply(200, { answer: body.operation === 'research' ? host.query : host.answer });
    }
    return reply(404);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const host = {
    env: {
      PAPERALONG_MODE: 'hosted',
      PAPERALONG_AUTHORIZE_URL: origin + '/authorize',
      PAPERALONG_BRIDGE_URL: origin,
      PAPERALONG_BRIDGE_SECRET: secret,
    },
    user: 'alice',
    users: { alice: user('u1', '林同学'), bob: user('u2', '陈同学') },
    calls,
    status: /** @type {Record<string, number>} */ ({}),
    answer: '模拟建议',
    query: '步行舒适度 热环境',
    revoke(name) {
      for (const [session, owner] of sessions) if (owner === name) sessions.delete(session);
    },
    async close() {
      server.close();
      server.closeAllConnections();
      await once(server, 'close');
    },
  };
  return host;
}
