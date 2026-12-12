import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { SyncQueue } from '../src/ui/useCloud.ts';
import { openSession, saveSession } from '../src/workspace/session.ts';
import { compact } from '../src/workspace/projects.ts';

const tex = (text: string) => openSession('test.tex', new TextEncoder().encode(text));
const project = { name: '论文', id: 'test', revision: 1, updated: 1, size: 60 };
const owner = '作者';
const user = { username: owner, used: 20, quota: 100 };
const response = (revision: number) => Response.json({ user, project: { ...project, revision } });

test('new input while writing is flushed after acknowledgement of the previous revision', async (t) => {
  const session = await tex('第一段');
  const queue = new SyncQueue(
    { owner, project, bytes: saveSession(session) },
    () => session,
    () => {},
  );
  t.after(() => queue.stop());
  const first = Promise.withResolvers<Response>();
  const revisions: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_path: string, options: RequestInit) => {
    const headers = new Headers(options.headers);
    assert.equal(headers.get('X-PaperAlong-User'), encodeURIComponent(owner));
    revisions.push(headers.get('X-Project-Revision')!);
    return revisions.length === 1 ? first.promise : response(3);
  });
  queue.change();
  const save = queue.flush();
  session.composition = { index: 0, value: '尚未提交的段落' };
  queue.change();
  const another = queue.flush();
  assert.equal(queue.unsaved, true);
  assert.deepEqual(revisions, ['1']);
  first.resolve(response(2));
  await Promise.all([save, another]);
  assert.deepEqual(revisions, ['1', '2']);
  assert.equal(queue.project.revision, 3);
  assert.equal(queue.unsaved, false);
  const restored = await openSession('restored.paperalong', queue.binding.bytes);
  assert.deepEqual(restored.composition, session.composition);
});

test('connection failure can retry but a conflicting version cannot overwrite a newer project', async (t) => {
  const session = await tex('原文');
  const queue = new SyncQueue(
    { owner, project, bytes: saveSession(session) },
    () => session,
    () => {},
  );
  t.after(() => queue.stop());
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    ++calls;
    if (calls === 1) throw Error('offline');
    if (calls === 2) return response(2);
    return Response.json({ error: '另一个版本' }, { status: 409 });
  });
  queue.change();
  await assert.rejects(queue.flush(), /连接失败/);
  assert.equal(queue.unsaved, true);
  await queue.flush();
  assert.equal(queue.unsaved, false);
  queue.change();
  await assert.rejects(queue.flush(), /另一个版本/);
  queue.change();
  await assert.rejects(queue.flush(true), /另一个版本/);
  assert.equal(queue.project.revision, 2);
  assert.equal(queue.state.phase, 'conflict');
  assert.equal(queue.unsaved, true);
  assert.equal(calls, 3);
});

test('compact upload never copies a different source even if both files have the same size', async () => {
  const previous = saveSession(await tex('a'.repeat(5000)));
  const next = saveSession(await tex('b'.repeat(5000)));
  assert.equal(compact(previous, next).copy, undefined);
  assert.ok(compact(previous, previous).copy);
});
