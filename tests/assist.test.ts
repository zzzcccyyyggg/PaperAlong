import { strict as assert } from 'node:assert';
import { test, type TestContext } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { modelConfig, modelMessages, makeApi } from '../server/assist.mjs';

const input = {
  mode: 'revise',
  text: '选文 ⟦1⟧',
  instruction: '精简',
  previous: '旧建议 ⟦1⟧',
  history: [{ question: '逻辑如何？', answer: '证据有限。' }],
};
const config = {
  model: 'test',
  endpoint: 'https://service.invalid/v1/chat/completions',
  key: 'dummy-local-test',
};
const headers = { 'content-type': 'application/json', 'X-PaperAlong': '1' };
const request = (body: unknown) => ({ method: 'POST', headers, body: JSON.stringify(body) });

async function listen(t: TestContext, send: typeof fetch, configured = true) {
  const s = createServer(makeApi(configured ? config : null, send));
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  t.after(() => {
    s.closeAllConnections();
    s.close();
  });
  const addr = s.address();
  assert.ok(addr && typeof addr !== 'string');
  return 'http://127.0.0.1:' + addr.port + '/api/';
}

test('configuration is optional, remote HTTP and embedded credentials rejected', () => {
  assert.equal(modelConfig({}), null);
  const env = { PAPERALONG_MODEL: 'm', PAPERALONG_CHAT_URL: 'http://localhost:7231/complete' };
  assert.equal(modelConfig(env)?.model, 'm');
  for (const url of ['http://test.invalid', 'https://user:pass@test.invalid']) {
    assert.throws(() => modelConfig({ ...env, PAPERALONG_CHAT_URL: url }));
  }
});

test('only confirmed selection, prior candidate and up to four turns are forwarded', async (t) => {
  let calls = 0;
  const url = await listen(t, async (dest, init) => {
    calls++;
    assert.equal(dest, config.endpoint);
    const forwarded = new Headers(init?.headers);
    assert.equal(forwarded.get('Authorization'), 'Bearer ' + config.key);
    assert.equal(init?.redirect, 'error');
    const payload = JSON.parse(String(init?.body));
    assert.equal(payload.model, 'test');
    assert.deepEqual(
      payload.messages.map((m: { role: string }) => m.role),
      ['system', 'user', 'assistant', 'user'],
    );
    assert.ok(!String(init?.body).includes('private-metadata'));
    assert.deepEqual(JSON.parse(payload.messages.at(-1).content), {
      选文: input.text,
      当前候选: input.previous,
      作者要求: input.instruction,
    });
    return Response.json({ choices: [{ message: { content: '建议 ⟦1⟧' } }] });
  });
  assert.deepEqual(await (await fetch(url + 'status')).json(), { model: 'test' });
  assert.equal(calls, 0);
  const res = await fetch(
    url + 'assist',
    request({ ...input, document: 'private-metadata', endpoint: 'private-metadata' }),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { answer: '建议 ⟦1⟧' });
  assert.equal(calls, 1);
  assert.match(modelMessages({ ...input, mode: 'discuss' })[0].content, /仅讨论/);
});

test('revision instructions respect the selected paragraph breaks, independently of prior turns', () => {
  const text = '树荫覆盖率较高。\n行人报告更舒适。';
  const messages = modelMessages({ ...input, text });
  assert.match(messages[0].content, /段落数量和顺序.*一个换行符/);
  assert.doesNotMatch(messages[0].content, /保持单个段落/);
  assert.equal(JSON.parse(messages.at(-1)!.content).选文, text);
  assert.match(modelMessages({ ...input, previous: text })[0].content, /保持单个段落/);
  assert.doesNotMatch(modelMessages({ ...input, text, mode: 'discuss' })[0].content, /段落数量/);
});

test('bad inputs and cross-site requests are blocked before model access', async (t) => {
  let calls = 0;
  const url = await listen(t, async () => {
    calls++;
    return Response.error();
  });
  const path = url + 'assist';
  for (const data of [
    { ...input, text: 'あ'.repeat(6001) },
    { ...input, history: Array(5).fill(input.history[0]) },
    { ...input, mode: 'apply' },
    { ...input, previous: null },
  ]) {
    assert.equal((await fetch(path, request(data))).status, 400);
  }
  assert.equal(
    (await fetch(path, { ...request(input), headers: { ...headers, 'sec-fetch-site': 'cross-site' } }))
      .status,
    403,
  );
  assert.equal(
    (await fetch(path, { ...request(input), headers: { 'content-type': 'application/json' } })).status,
    403,
  );
  assert.equal((await fetch(path, request({ text: 'x'.repeat(400000) }))).status, 413);
  assert.equal(calls, 0);
});

test('offline and upstream failures cannot expose upstream messages or credentials', async (t) => {
  const offline = await listen(t, async () => Response.error(), false);
  assert.equal((await fetch(offline + 'assist', request(input))).status, 503);
  const url = await listen(t, async () => new Response(config.key, { status: 401 }));
  const res = await fetch(url + 'assist', request(input));
  assert.equal(res.status, 502);
  assert.ok(!(await res.text()).includes(config.key));
});

test('closing a request cancels the upstream request', { timeout: 5000 }, async (t) => {
  const started = Promise.withResolvers<void>(),
    cancelled = Promise.withResolvers<void>();
  const url = await listen(t, async (_url, init) => {
    const signal = init!.signal!;
    signal.addEventListener('abort', () => cancelled.resolve(), { once: true });
    started.resolve();
    await cancelled.promise;
    throw Error('aborted');
  });
  const ctrl = new AbortController();
  const res = fetch(url + 'assist', { ...request(input), signal: ctrl.signal });
  await started.promise;
  ctrl.abort();
  await assert.rejects(res, { name: 'AbortError' });
  await cancelled.promise;
});

test('server accepts only bounded explicit context and drops unrelated fields', () => {
  const messages = modelMessages({
    ...input,
    context: { before: '前文', after: '后文', extra: 'private-data' },
  });
  const prompt = JSON.parse(messages.at(-1)!.content);
  assert.equal(prompt.参考前文, '前文');
  assert.equal(prompt.参考后文, '后文');
  assert.ok(!JSON.stringify(messages).includes('private-data'));
  assert.throws(() => modelMessages({ ...input, context: { before: 'x'.repeat(601), after: '' } }));
  assert.throws(() => modelMessages({ ...input, context: null }));
});
