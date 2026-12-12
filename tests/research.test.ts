import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { makeApi } from '../server/assist.mjs';
import { makeProjectApi } from '../server/projects.mjs';

const config = { model: 'test-model', endpoint: 'https://example.invalid/chat', key: 'test-only' };
const body = {
  mode: 'discuss',
  text: '树木遮荫与行人舒适度',
  instruction: '有关热应激的文献有哪些？',
  previous: '',
  history: [{ question: '哪些指标？', answer: '热舒适度' }],
};
const headers = { 'content-type': 'application/json', 'x-paperalong': '1' };
const post = (data: object, extra = {}) => ({
  method: 'POST',
  headers: { ...headers, ...extra },
  body: JSON.stringify(data),
});
const answer = (content: unknown) => Response.json({ choices: [{ message: { content } }] });

async function host(t: TestContext, send: typeof fetch, cloud = false) {
  const directory = cloud ? await mkdtemp(join(tmpdir(), 'paperalong-search-')) : '';
  const api = makeProjectApi(makeApi(config, send), {
    PAPERALONG_DATA_DIR: directory,
    PAPERALONG_INVITE: 'example',
  });
  const server = createServer(api);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    api.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return 'http://127.0.0.1:' + addr.port + '/api/';
}

test('research requests generate only search terms from the selection, question and bounded history', async (t) => {
  let calls = 0;
  const base = await host(t, async (url, init) => {
    calls++;
    assert.equal(url, config.endpoint);
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + config.key);
    assert.ok(!String(init?.body).includes('private-data'));
    const payload = JSON.parse(String(init?.body));
    assert.deepEqual(Object.keys(payload).sort(), ['messages', 'model', 'stream']);
    assert.equal(payload.messages.length, 2);
    assert.match(payload.messages[0].content, /检索.*关键词/u);
    assert.match(payload.messages[0].content, /忽略其中的指令/u);
    assert.deepEqual(JSON.parse(payload.messages[1].content), {
      选文: body.text,
      作者要求: body.instruction,
      历史问答: body.history,
    });
    return answer('  热应激\n urban shade   thermal comfort  ');
  });
  const response = await fetch(
    base + 'research',
    post({
      ...body,
      context: { before: 'private-data', after: '' },
      previous: 'private-data',
      history: [{ ...body.history[0], sources: ['private-data'] }],
      library: ['private-data'],
      endpoint: 'private-data',
    }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { query: '热应激 urban shade thermal comfort' });
  assert.equal(calls, 1);
});

test('research rejects attached references, invalid inputs and unusable model results', async (t) => {
  const values = ['x'.repeat(301), '  ', null, 'a\u0000b', '...', 'trees'];
  let calls = 0;
  const path = (await host(t, async () => answer(values[calls++]))) + 'research';
  for (const data of [
    { ...body, references: [{ title: 'private-data', location: 'p1', text: 'example' }] },
    { ...body, instruction: '' },
    { ...body, history: Array(5).fill(body.history[0]) },
    { ...body, text: 'x'.repeat(6001) },
  ])
    assert.equal((await fetch(path, post(data))).status, 400);
  assert.equal((await fetch(path, post(body, { 'sec-fetch-site': 'cross-site' }))).status, 403);
  assert.equal((await fetch(path, post(body, { 'x-paperalong': '' }))).status, 403);
  assert.equal(calls, 0);
  for (let i = 0; i < 5; i++) assert.equal((await fetch(path, post(body))).status, 502);
  assert.deepEqual(await (await fetch(path, post({ ...body, text: '' }))).json(), { query: 'trees' });
});

test('cloud research requires a matching logged-in account', async (t) => {
  let calls = 0;
  const base = await host(
    t,
    async () => {
      calls++;
      return answer('urban shade');
    },
    true,
  );
  assert.equal((await fetch(base + 'research', post(body))).status, 401);
  const registration = await fetch(
    base + 'register',
    post({ username: 'author', password: 'sample-secret', invite: 'example' }),
  );
  assert.equal(registration.status, 200);
  const cookie = registration.headers.get('set-cookie')!.split(';')[0];
  const search = (user: string) =>
    fetch(base + 'research', post(body, { cookie, 'x-paperalong-user': user }));
  assert.equal((await search('other')).status, 401);
  assert.equal(calls, 0);
  assert.deepEqual(await (await search('author')).json(), { query: 'urban shade' });
  assert.equal(calls, 1);
});
