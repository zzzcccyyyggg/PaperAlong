import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { makeApi, modelConfig, modelMessages } from '../server/assist.mjs';
import { platformConfig } from '../server/platform.mjs';
import { makeProjectApi } from '../server/projects.mjs';
import { startHost } from './host-fixture.mjs';

const input = { mode: 'discuss', text: '选文', instruction: '分析证据', previous: '', history: [] };
function post(data: object, extra: Record<string, string> = {}): RequestInit {
  return {
    method: 'POST',
    headers: { 'X-PaperAlong': '1', 'Content-Type': 'application/json', ...extra },
    body: JSON.stringify(data),
  };
}

// fetch always sets Sec-Fetch-Mode to cors. Sign-in starts with a top-level navigation.
function navigate(url: string, headers: Headers) {
  headers.set('Sec-Fetch-Mode', 'navigate');
  return new Promise<Response>((resolve, reject) => {
    get(url, { headers: Object.fromEntries(headers) }, (res) => {
      res.resume();
      const response = new Headers();
      for (const [key, values] of Object.entries(res.headersDistinct))
        for (const value of values ?? []) response.append(key, value);
      resolve(new Response(null, { status: res.statusCode, headers: response }));
    }).on('error', reject);
  });
}

async function setup(t: TestContext) {
  const host = await startHost();
  const folder = await mkdtemp(join(tmpdir(), 'paperalong-hosted-'));
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  let handler: ReturnType<typeof makeProjectApi> | undefined;
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    handler?.close();
    await host.close();
    await rm(folder, { recursive: true, force: true });
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  const env = {
    ...host.env,
    PAPERALONG_PUBLIC_ORIGIN: origin,
    PAPERALONG_DATA_DIR: folder,
    PAPERALONG_QUOTA_MB: '1',
  };
  function restart() {
    if (handler) {
      server.off('request', handler);
      handler.close();
    }
    handler = makeProjectApi(makeApi(modelConfig(env)), env);
    server.on('request', handler);
  }
  restart();

  function browser() {
    const cookies = new Map<string, string>();
    async function request(path: string, init?: RequestInit, status = 200) {
      const headers = new Headers(init?.headers);
      if (cookies.size) headers.set('Cookie', [...cookies.values()].join('; '));
      const url = origin + '/api/' + path;
      const res = path.startsWith('auth/')
        ? await navigate(url, headers)
        : await fetch(url, { ...init, headers, redirect: 'manual' });
      assert.equal(res.status, status, (init?.method ?? 'GET') + ' ' + path.split('?')[0]);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      for (const cookie of res.headers.getSetCookie()) {
        assert.match(cookie, /HttpOnly/i);
        const name = cookie.split('=')[0];
        if (/Max-Age=0\b/i.test(cookie)) cookies.delete(name);
        else cookies.set(name, cookie.split(';')[0]);
      }
      return res;
    }
    async function authorize(name: 'alice' | 'bob') {
      host.user = name;
      const start = await request('auth/start', undefined, 302);
      const location = start.headers.get('location')!;
      assert.ok(location.startsWith(env.PAPERALONG_AUTHORIZE_URL + '?'));
      assert.ok(!location.includes(env.PAPERALONG_BRIDGE_SECRET));
      const auth = await fetch(location, { redirect: 'manual' });
      assert.equal(auth.status, 302);
      const callback = auth.headers.get('location')!;
      assert.ok(callback.startsWith(origin + '/api/auth/callback?'));
      return callback.slice((origin + '/api/').length);
    }
    async function login(name: 'alice' | 'bob') {
      const callback = await authorize(name);
      const res = await request(callback, undefined, 302);
      assert.equal(new URL(res.headers.get('location')!, origin).href, origin + '/');
      const profile = await (await request('account')).json();
      const { username } = profile.user;
      assert.ok(username);
      assert.equal(profile.user.displayName, host.users[name].displayName);
      assert.equal(profile.model, host.users[name].model);
      const session = host.calls.findLast((c) => c.path === '/v1/session')?.body.session;
      assert.equal(typeof session, 'string');
      const visible = JSON.stringify([profile, res.headers.getSetCookie()]);
      assert.ok(!visible.includes(env.PAPERALONG_BRIDGE_SECRET));
      assert.ok(!visible.includes(String(session)));
      async function asUser(path: string, init?: RequestInit, status = 200) {
        const headers = new Headers(init?.headers);
        headers.set('X-PaperAlong-User', encodeURIComponent(username));
        return request(path, { ...init, headers }, status);
      }
      return { asUser, request, profile, callback };
    }
    return { request, authorize, login };
  }
  return { host, browser, env, restart };
}

test('hosted configuration rejects incomplete, insecure and mixed account modes', async (t) => {
  const { env } = await setup(t);
  for (const invalid of [
    { PAPERALONG_MODE: 'standalone' },
    { PAPERALONG_MODE: 'typo' },
    { PAPERALONG_DATA_DIR: '' },
    { PAPERALONG_PUBLIC_ORIGIN: '' },
    { PAPERALONG_PUBLIC_ORIGIN: 'https://papers.invalid/subpath' },
    { PAPERALONG_AUTHORIZE_URL: 'https://papers.invalid/start?redirect=other' },
    { PAPERALONG_BRIDGE_URL: 'http://remote.invalid' },
    { PAPERALONG_BRIDGE_URL: 'https://user@bridge.invalid' },
    { PAPERALONG_BRIDGE_SECRET: 'too short' },
    { PAPERALONG_INVITE: 'local-invite' },
    { PAPERALONG_MODEL: 'local-model' },
    { PAPERALONG_HOME_URL: 'javascript:alert(1)' },
    { PAPERALONG_WALLET_URL: 'https://campus.invalid/?token=do-not-publish' },
    { PAPERALONG_THEME: 'unlisted' },
    { PAPERALONG_LOGO_PATH: 'public/mark.svg' },
  ])
    assert.throws(() => platformConfig({ ...env, ...invalid }), Object.keys(invalid)[0]);
});

test('hosted login binds the one-time code to the initiating browser, without local sign-in', async (t) => {
  const { host, browser } = await setup(t);
  const client = browser();
  const profile = await (await client.request('account')).json();
  assert.equal(profile.enabled, true);
  assert.equal(profile.registration, false);
  assert.equal(profile.site.hosted, true);
  assert.equal(profile.user, null);
  for (const path of ['login', 'register']) await client.request(path, post({}), 404);
  const callback = await client.authorize('alice');
  await browser().request(callback, undefined, 400);
  await client.request(callback.replace('state=', 'state=wrong'), undefined, 400);
  for (const extra of ['&code=other', '&state=other', '&error=access_denied'])
    await client.request(callback + extra, undefined, 400);
  assert.equal(host.calls.length, 0);
  const alice = await client.login('alice');
  await alice.request(alice.callback, undefined, 400);
  assert.equal(host.calls.filter((c) => c.path === '/v1/exchange').length, 1);
  await alice.request('projects', undefined, 401);
  await alice.request('logout', post({}), 401);
  await alice.asUser('logout', post({}));
  assert.ok(host.calls.some((c) => c.path === '/v1/logout'));
  await alice.asUser('projects', undefined, 401);
});

test('malformed exchange responses consume the grant and never create a browser session', async (t) => {
  const { host, browser } = await setup(t);
  const client = browser();
  const callback = await client.authorize('alice');
  host.status['/v1/exchange'] = 200; // A JSON error body with no session.
  await client.request(callback, undefined, 503);
  await client.request(callback, undefined, 400);
  assert.equal(host.calls.length, 1);
  assert.equal((await (await client.request('account')).json()).user, null);
});

test('equal display names have distinct project spaces and stale tabs cannot switch owners', async (t) => {
  const { host, browser } = await setup(t);
  host.users.bob.displayName = host.users.alice.displayName;
  const alice = await browser().login('alice');
  const bob = await browser().login('bob');
  assert.notEqual(alice.profile.user.username, bob.profile.user.username);
  const upload = {
    method: 'POST',
    headers: {
      'X-PaperAlong': '1',
      'Content-Type': 'application/octet-stream',
      'X-Project-Name': encodeURIComponent('未公开的论文'),
    },
    body: 'private manuscript',
  };
  const { project, user } = await (await alice.asUser('projects', upload, 201)).json();
  const path = 'projects/' + project.id;
  assert.equal(user.used, upload.body.length);
  assert.equal(user.quota, 1048576);
  const list = await (await bob.asUser('projects')).json();
  assert.deepEqual(list.projects, []);
  assert.equal(list.user.used, 0);
  await bob.asUser(path, undefined, 404);
  await bob.asUser(path + '/versions/1', undefined, 404);
  await bob.asUser(path, { ...post({ revision: 1 }), method: 'DELETE' }, 404);
  await bob.request(
    'projects',
    {
      ...upload,
      headers: {
        ...upload.headers,
        'X-PaperAlong-User': encodeURIComponent(alice.profile.user.username),
      },
    },
    401,
  );
  host.users.alice.displayName = '新昵称';
  const phone = await browser().login('alice');
  assert.equal(phone.profile.user.username, alice.profile.user.username);
  assert.equal(await (await phone.asUser(path)).text(), upload.body);
  assert.ok(!JSON.stringify(host.calls).includes(upload.body));
  host.revoke('alice');
  await phone.asUser(path, undefined, 401);
  assert.equal((await (await alice.request('account')).json()).user, null);
  await bob.asUser('projects');
});

test('the same subject in another tenant or issuer gets a separate account', async (t) => {
  const { host, browser } = await setup(t);
  const names = new Set();
  const { tenant, issuer } = host.users.alice;
  for (const [space, source] of [
    [tenant, issuer],
    ['other', issuer],
    [tenant, 'other'],
  ]) {
    host.users.alice.tenant = space;
    host.users.alice.issuer = source;
    const { profile } = await browser().login('alice');
    names.add(profile.user.username);
  }
  assert.equal(names.size, 3);
});

test('a session whose platform identity changes is permanently invalidated', async (t) => {
  const { host, browser, env } = await setup(t);
  const alice = await browser().login('alice');
  const db = await readFile(join(env.PAPERALONG_DATA_DIR, 'paperalong.sqlite'));
  const session = host.calls.find((c) => c.path === '/v1/session')!.body.session;
  assert.ok(!db.includes(String(session)));
  const subject = host.users.alice.subject;
  host.users.alice.subject = host.users.bob.subject;
  assert.equal((await (await alice.request('account')).json()).user, null);
  host.users.alice.subject = subject;
  await alice.asUser('projects', undefined, 401);
  await alice.asUser('assist', post(input), 401);
  assert.ok(!host.calls.some((c) => c.path === '/v1/complete'));
});

test('only server-verified identity, model and bounded messages reach the billing endpoint', async (t) => {
  const { host, browser } = await setup(t);
  const { asUser, request } = await browser().login('alice');
  const calls = () => host.calls.filter((c) => c.path === '/v1/complete');
  await request('assist', post(input), 401);
  await request('assist', post(input, { 'X-PaperAlong-User': 'other' }), 401);
  await asUser('assist', post(input, { 'Sec-Fetch-Site': 'cross-site' }), 403);
  await asUser(
    'assist',
    post(input, {
      origin: 'https://foreign.invalid',
      'X-Forwarded-Host': 'foreign.invalid',
      'X-Forwarded-Proto': 'https',
    }),
    403,
  );
  await asUser('assist', post({ ...input, text: '长'.repeat(6001) }), 400);
  await asUser('assist', post(input, { 'X-PaperAlong-Request-ID': 'invalid' }), 400);
  assert.equal(calls().length, 0);
  const requestId = randomUUID();
  const attempt = post(
    { ...input, ...host.users.bob, requestId: 'wrong', operation: 'research', model: 'wrong' },
    { 'X-PaperAlong-Request-ID': requestId, Authorization: 'Bearer browser-token' },
  );
  const result = await asUser('assist', attempt);
  assert.deepEqual(await result.json(), { answer: host.answer });
  await asUser('assist', attempt, 409);
  assert.equal(calls().length, 1);
  const { body, headers } = calls()[0];
  assert.equal(headers.cookie, undefined);
  const { issuer, tenant, subject, model } = host.users.alice;
  const session = host.calls.find((c) => c.path === '/v1/session')!.body.session;
  assert.deepEqual(body, {
    session,
    issuer,
    tenant,
    subject,
    model,
    requestId,
    operation: 'assist',
    messages: modelMessages(input),
    stream: false,
  });
  assert.deepEqual(await (await asUser('research', post(input))).json(), { query: host.query });
  assert.equal(calls().length, 2);
  assert.equal(calls()[1].body.operation, 'research');
  assert.deepEqual(calls()[1].body.messages, modelMessages(input, true));
  assert.notEqual(calls()[1].body.requestId, requestId);
});

test('platform errors stay private, never fall back to a different model or session', async (t) => {
  const { host, browser } = await setup(t);
  const { asUser, request } = await browser().login('alice');
  for (const status of [402, 429, 500, 200]) {
    host.status['/v1/complete'] = status;
    const res = await asUser('assist', post(input), [402, 429].includes(status) ? status : 502);
    assert.doesNotMatch(await res.text(), /private platform detail/);
  }
  host.users.alice.model = null;
  await asUser('assist', post(input), 503);
  await asUser('projects');
  host.status['/v1/session'] = 500;
  await asUser('assist', post(input), 503);
  assert.equal(host.calls.filter((c) => c.path === '/v1/complete').length, 4);
  host.status['/v1/session'] = 403;
  assert.equal((await (await request('account')).json()).user, null);
  await asUser('research', post(input), 401);
});

test('loss of the platform blocks project and model access without logging the user out', async (t) => {
  const { host, browser } = await setup(t);
  const { asUser, request } = await browser().login('alice');
  host.status['/v1/session'] = 503;
  await request('account', undefined, 503);
  delete host.status['/v1/session'];
  await asUser('projects');
  await host.close();
  await asUser('projects', undefined, 503);
  await asUser('assist', post(input), 503);
  assert.ok(!host.calls.some((c) => c.path === '/v1/complete'));
});

test('platform quotas apply to the verified user and are checked again for subsequent saves', async (t) => {
  const { host, browser } = await setup(t);
  host.users.alice.quotaMB = 2;
  const { profile, asUser } = await browser().login('alice');
  assert.equal(profile.user.quota, 2 * 1024 * 1024);
  const upload = {
    method: 'POST',
    headers: {
      'X-PaperAlong': '1',
      'Content-Type': 'application/octet-stream',
      'X-Project-Name': 'test',
    },
    body: 'x'.repeat(1024 * 1024 + 1),
  };
  await (await browser().login('bob')).asUser('projects', upload, 413);
  const { project, user } = await (await asUser('projects', upload, 201)).json();
  assert.equal(user.quota, profile.user.quota);
  host.users.alice.quotaMB = 1;
  assert.equal((await (await asUser('projects')).json()).user.quota, 1024 * 1024);
  await asUser(
    'projects/' + project.id,
    { ...upload, method: 'PUT', headers: { ...upload.headers, 'X-Project-Revision': '1' } },
    413,
  );
  assert.equal((await (await asUser('projects/' + project.id)).text()).length, upload.body.length);
  host.users.alice.quotaMB = -1;
  await asUser('projects', undefined, 503);
});

test('reopening storage keeps authenticated projects and duplicate protection, but not pending logins', async (t) => {
  const { host, browser, restart } = await setup(t);
  const alice = await browser().login('alice');
  const { project } = await (
    await alice.asUser(
      'projects',
      {
        method: 'POST',
        headers: {
          'X-PaperAlong': '1',
          'Content-Type': 'application/octet-stream',
          'X-Project-Name': 'restart',
        },
        body: 'works across upgrades',
      },
      201,
    )
  ).json();
  const attempt = post(input, { 'X-PaperAlong-Request-ID': randomUUID() });
  await alice.asUser('assist', attempt);
  const pending = browser();
  const callback = await pending.authorize('bob');
  restart();
  await pending.request(callback, undefined, 400);
  assert.equal(await (await alice.asUser('projects/' + project.id)).text(), 'works across upgrades');
  await alice.asUser('assist', attempt, 409);
  assert.equal(host.calls.filter((c) => c.path === '/v1/complete').length, 1);
});

test('HTTPS deployments use host-only cookies and the configured redirect origin', async (t) => {
  const { env, browser, restart } = await setup(t);
  env.PAPERALONG_PUBLIC_ORIGIN = 'https://papers.example.org';
  restart();
  const res = await browser().request('auth/start', undefined, 302);
  const cookie = res.headers.getSetCookie()[0];
  assert.match(cookie, /^__Host-pa_login=/);
  assert.match(cookie, /; Secure; Path=\/$/);
  assert.match(cookie, /; SameSite=Lax;/);
  assert.doesNotMatch(cookie, /domain=/i);
  const dest = new URL(res.headers.get('location')!);
  assert.equal(dest.searchParams.get('redirect_uri'), 'https://papers.example.org/api/auth/callback');
});
