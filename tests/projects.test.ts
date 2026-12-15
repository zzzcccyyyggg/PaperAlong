import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { makeProjectApi } from '../server/projects.mjs';
import { compact, createProject, projectSummary, updateProject } from '../src/workspace/projects.ts';
import { openSession, saveSession } from '../src/workspace/session.ts';
import { targetFor } from '../src/document/model.ts';

const credentials = { username: 'Amy研究', password: 'Example-pass123', invite: 'test-invitation' };
const write = { 'X-PaperAlong': '1', 'Content-Type': 'application/json' };
const proxy = {
  origin: 'https://papers.example.org',
  'x-forwarded-proto': 'https',
  'x-forwarded-host': 'papers.example.org',
};
function json(data: object, method = 'POST', headers: Record<string, string> = {}): RequestInit {
  return { method, headers: { ...write, ...headers }, body: JSON.stringify(data) };
}
function upload(bytes: Uint8Array, revision = 0, extra: Record<string, string> = {}): RequestInit {
  return {
    method: revision ? 'PUT' : 'POST',
    headers: {
      ...write,
      'Content-Type': 'application/octet-stream',
      'X-Project-Name': encodeURIComponent('我的论文'),
      'X-Project-Revision': String(revision),
      ...extra,
    },
    body: Uint8Array.from(bytes),
  };
}

async function temp(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'paperalong-test-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

async function listen(t: TestContext, directory: string, invite = credentials.invite) {
  const handler = makeProjectApi((_req: IncomingMessage, res: ServerResponse) => res.end('model stub'), {
    PAPERALONG_DATA_DIR: directory,
    PAPERALONG_INVITE: invite,
    PAPERALONG_QUOTA_MB: '1',
  });
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  function close() {
    if (!server.listening) return;
    server.closeAllConnections();
    server.close();
    handler.close();
  }
  t.after(close);
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port + '/api/';
  function session(cookie = '') {
    return async (path: string, init?: RequestInit, status = 200) => {
      const headers = new Headers(init?.headers);
      if (cookie) headers.set('Cookie', cookie);
      const response = await fetch(url + path, { ...init, headers });
      assert.equal(response.status, status, (init?.method ?? 'GET') + ' ' + path);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      return response;
    };
  }
  async function register(username = credentials.username) {
    const response = await session()('register', json({ ...credentials, username }, 'POST', proxy));
    const cookie = response.headers.get('set-cookie')!;
    assert.match(cookie, /HttpOnly; SameSite=Strict; Max-Age=\d+; Secure/);
    return { request: session(cookie.split(';')[0]), profile: await response.json() };
  }
  return { register, session, anonymous: session(), close };
}

test('private spaces are opt-in and protect the model and projects once enabled', async (t) => {
  const local = await listen(t, '');
  assert.deepEqual(await (await local.anonymous('account')).json(), {
    enabled: false,
    registration: false,
    user: null,
  });
  assert.equal(await (await local.anonymous('assist', json({}))).text(), 'model stub');
  const folder = await temp(t);
  const { anonymous, register, session } = await listen(t, folder);
  assert.deepEqual(await (await anonymous('account')).json(), {
    enabled: true,
    registration: true,
    user: null,
  });
  await anonymous('projects', undefined, 401);
  await anonymous('account', { headers: { 'sec-fetch-site': 'cross-site' } }, 403);
  await anonymous('assist', json({}), 401);
  await anonymous('register', json({ ...credentials, invite: 'wrong' }), 403);
  await anonymous('register', json({ ...credentials, password: 'short' }), 400);
  await anonymous('register', json(credentials, 'POST', { 'sec-fetch-site': 'cross-site' }), 403);
  await anonymous('register', json(credentials, 'POST', { origin: 'https://invalid.example' }), 403);
  await anonymous('register', json(credentials, 'POST', { 'X-PaperAlong': '' }), 403);

  const { request, profile } = await register();
  assert.deepEqual(profile.user, { username: 'amy研究', used: 0, quota: 1048576 });
  assert.equal(await (await request('assist', json({}))).text(), 'model stub');
  await request('assist', json({}, 'POST', { 'x-paperalong-user': 'other' }), 401);
  await request('logout', json({}, 'POST', { 'x-paperalong-user': 'other' }), 401);
  await request('logout', json({}));
  await request('projects', undefined, 401);
  await anonymous('login', json({ ...credentials, password: 'bad-password' }), 401);
  const login = await anonymous('login', json(credentials));
  const loggedIn = session(login.headers.get('set-cookie')!.split(';')[0]);
  const reopened = await loggedIn('account');
  assert.deepEqual(await reopened.json(), profile);
  const db = await readFile(join(folder, 'paperalong.sqlite'));
  assert.equal(db.includes(credentials.password), false);
  assert.equal(db.includes(credentials.invite), false);
  assert.equal(db.includes(login.headers.get('set-cookie')!.split(';')[0].split('=')[1]), false);

  const closed = await listen(t, folder, '');
  await closed.anonymous('register', json(credentials), 403);
  await closed.anonymous('login', json(credentials));
});

test('projects isolate accounts and reject stale saves, renames and deletes', async (t) => {
  const host = await listen(t, await temp(t));
  const { request } = await host.register();
  const other = (await host.register('other')).request;
  const old = strToU8('old version');
  const next = strToU8('my new version');
  await request('projects', upload(old, 0, { 'x-paperalong-user': 'other' }), 401);
  await request('projects', upload(old, 0, { 'x-project-name': '%00' }), 400);
  const { project } = await (await request('projects', upload(old), 201)).json();
  assert.equal(project.name, '我的论文');
  assert.equal(project.revision, 1);
  assert.equal(project.size, old.length);
  const path = 'projects/' + project.id;
  assert.deepEqual((await (await other('projects')).json()).projects, []);
  for (const suffix of ['', '/versions', '/versions/1']) await other(path + suffix, undefined, 404);
  await other(path, upload(next, 1), 404);
  await other(path, json({ revision: 1, name: 'rename' }, 'PATCH'), 404);
  await other(path, json({ revision: 1 }, 'DELETE'), 404);
  const save = await (await request(path, upload(next, 1))).json();
  assert.equal(save.project.revision, 2);
  await request(path, upload(old, 1), 409);
  await request(path, json({ revision: 1, name: 'rename' }, 'PATCH'), 409);
  await request(path, json({ revision: 1 }, 'DELETE'), 409);
  const renamed = await (await request(path, json({ revision: 2, name: '正确的名称' }, 'PATCH'))).json();
  assert.equal(renamed.project.revision, 3);
  assert.equal(renamed.project.name, '正确的名称');
  assert.equal(renamed.user.used, old.length + next.length);
  const latest = await request(path);
  assert.equal(latest.headers.get('x-project-revision'), '3');
  assert.deepEqual(new Uint8Array(await latest.arrayBuffer()), next);
  assert.deepEqual(new Uint8Array(await (await request(path + '/versions/1')).arrayBuffer()), old);
  const removed = await (await request(path, json({ revision: 3 }, 'DELETE'))).json();
  assert.equal(removed.user.used, 0);
  await request(path + '/versions/1', undefined, 404);
});

test('compact saves preserve the original, enforce quota atomically and never mix revisions', async (t) => {
  const { request } = await (await listen(t, await temp(t))).register();
  const bytes = (text: string) =>
    zipSync(
      {
        'workspace.json': strToU8(text),
        'source.docx': new Uint8Array(800000).fill(42),
      },
      { level: 0 },
    );
  const old = bytes('old selection');
  const next = bytes('a newly edited section');
  const { project, user } = await (await request('projects', upload(old), 201)).json();
  const path = 'projects/' + project.id;
  assert.equal(user.used, old.length);
  const { body, copy } = compact(old, next);
  assert.ok(copy && body.length < 500);
  await request(path, upload(body, 1, { 'x-copy-source': '0,800000,0' }), 400);
  await request(path, upload(body, 1, { 'x-copy-source': '1,99000000,0' }), 413);
  await request(path, upload(body, 1, { 'x-copy-source': '1,,1' }), 400);
  const [from, length, to] = copy.split(',').map(Number);
  await request(path, upload(body, 1, { 'x-copy-source': [from + 1, length, to].join(',') }), 400);
  await request(path, upload(body, 1, { 'x-copy-source': [from, length, to + 1].join(',') }), 400);
  const save = upload(body, 1, { 'x-copy-source': copy });
  const result = await (await request(path, save)).json();
  assert.ok(result.user.used < 801000);
  assert.equal(result.project.size, next.length);
  await request(path, save, 409);
  await request(path, upload(new Uint8Array(300000), 2), 413);
  await request('projects', upload(old), 413);
  const list = await (await request('projects')).json();
  assert.deepEqual(list, { projects: [result.project], user: result.user });
  assert.deepEqual(new Uint8Array(await (await request(path)).arrayBuffer()), next);
  assert.deepEqual(new Uint8Array(await (await request(path + '/versions/1')).arrayBuffer()), old);
});

test('restore preserves pre-restore data, autosaves coalesce and history is bounded', async (t) => {
  const { request } = await (await listen(t, await temp(t))).register();
  const { project } = await (await request('projects', upload(strToU8('first')), 201)).json();
  const path = 'projects/' + project.id;
  const history = async () =>
    (await (await request(path + '/versions')).json()).versions.map(
      (row: { revision: number }) => row.revision,
    );
  for (let i = 1; i <= 4; i++) await request(path, upload(strToU8('auto' + i), i));
  assert.deepEqual(await history(), [5, 4, 1]);
  const prior = await request(path + '/versions/1');
  const force = { 'x-checkpoint': '1' };
  await request(path, upload(new Uint8Array(await prior.arrayBuffer()), 5, force));
  assert.equal(await (await request(path)).text(), 'first');
  for (let i = 6; i <= 9; i++) await request(path, upload(strToU8('auto' + i), i));
  assert.deepEqual(await history(), [10, 9, 6, 5, 1]);
  assert.equal(await (await request(path + '/versions/5')).text(), 'auto4');
  for (let i = 10; i <= 33; i++) await request(path, upload(strToU8('manual' + i), i, force));
  assert.deepEqual(
    await history(),
    Array.from({ length: 21 }, (_, i) => 34 - i),
  );
  await request(path + '/versions/5', undefined, 404);
});

test('summary headers describe the saved manuscript and count only live work', async (t) => {
  const s = await openSession('private.tex', strToU8('abc def\nghi'));
  const { book, discussions, drafts } = s;
  const target = targetFor(book.blocks[0]);
  const stale = targetFor({ ...book.blocks[0], text: 'earlier' });
  for (const t of [target, stale]) {
    drafts!.save({ target: t, value: 'private', start: 0, end: 0 });
    discussions.open(t).update({ proposal: 'private' });
  }
  s.composition = { index: 0, value: 'private' };
  s.notes = [{ id: target.block.id, target, body: 'private', quote: target.original }];
  discussions.open(targetFor(book.blocks[1]), true).update({ input: 'private' });
  discussions.addReference({ title: 'private.pdf', parts: [{ text: 'private', location: '1' }] });
  const summary = { format: 'tex', words: 9, drafts: 2, pending: 1, notes: 1, references: 1 };
  assert.deepEqual(projectSummary(s), summary);
  const sent: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const header = new Headers(options.headers).get('x-project-summary');
    assert.ok(header && header.length <= 256 && !header.includes('private'));
    sent.push(JSON.parse(header));
    return Response.json({ project: { id: 'test', revision: 1 } });
  });
  const { binding } = await createProject('test', '示例项目', s);
  s.composition = undefined;
  drafts!.remove(target);
  await updateProject(binding, saveSession(s), true, projectSummary(s));
  assert.deepEqual(sent, [summary, { ...summary, drafts: 0 }]);
});

test('summary metadata is bounded, versioned, and preserved on rename', async (t) => {
  const { request } = await (await listen(t, await temp(t))).register();
  const bytes = strToU8('manuscript contents stay opaque');
  const summary = { format: 'docx', words: 1000, drafts: 1, pending: 1, notes: 0, references: 2 };
  const send = (revision: number, value: string) =>
    upload(bytes, revision, { 'x-project-summary': value });
  for (const value of [
    '',
    'null',
    '[]',
    '{',
    JSON.stringify(summary).replace('{', '{' + ' '.repeat(257)),
    JSON.stringify({ ...summary, title: 'must not be indexed' }),
    JSON.stringify({ ...summary, format: 'txt' }),
    JSON.stringify({ ...summary, drafts: undefined }),
    JSON.stringify({ ...summary, words: -1 }),
    JSON.stringify({ ...summary, pending: 1.1 }),
    JSON.stringify({ ...summary, notes: '1' }),
    JSON.stringify({ ...summary, references: Number.MAX_SAFE_INTEGER }),
  ])
    await request('projects', send(0, value), 400);
  const { project } = await (await request('projects', send(0, JSON.stringify(summary)), 201)).json();
  assert.deepEqual(project.summary, summary);
  const path = 'projects/' + project.id;
  const rename = await request(path, json({ revision: 1, name: '新名称' }, 'PATCH'));
  const renamed = await rename.json();
  assert.deepEqual(renamed.project.summary, summary);
  assert.deepEqual((await (await request('projects')).json()).projects, [renamed.project]);
  const next = { ...summary, drafts: 0, words: 1234 };
  await request(path, send(2, '{'), 400);
  await request(path, send(2, JSON.stringify(next)));
  const versions = (await (await request(path + '/versions')).json()).versions;
  assert.deepEqual(
    versions.map((v: { summary: unknown }) => v.summary),
    [next, summary, summary],
  );
  const legacy = await (await request(path, upload(bytes, 3))).json();
  assert.equal('summary' in legacy.project, false);
});

test('0.5 database upgrades preserve sessions and versions without backfilling old content', async (t) => {
  const dir = await temp(t);
  const old = await listen(t, dir);
  const { request } = await old.register();
  const { project } = await (await request('projects', upload(strToU8('original')), 201)).json();
  const login = await old.anonymous('login', json(credentials));
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  old.close();

  // Removing the additional table reproduces the 0.5.0 schema.
  const db = new DatabaseSync(join(dir, 'paperalong.sqlite'));
  try {
    db.exec('DROP TABLE summaries');
  } finally {
    db.close();
  }
  const resumed = (await listen(t, dir)).session(cookie);
  const path = 'projects/' + project.id;
  assert.deepEqual((await (await resumed('projects')).json()).projects, [project]);
  const summary = { format: 'tex', words: 3, drafts: 0, notes: 0, references: 0, pending: 0 };
  await resumed(path, upload(strToU8('new'), 1, { 'x-project-summary': JSON.stringify(summary) }));
  assert.equal(await (await resumed(path + '/versions/1')).text(), 'original');
  assert.deepEqual((await (await resumed('projects')).json()).projects[0].summary, summary);
});
