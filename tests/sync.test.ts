import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { SyncQueue } from '../src/ui/useCloud.ts';
import { openSession, saveSession } from '../src/workspace/session.ts';
import { compact, sameWorkspaceContent } from '../src/workspace/projects.ts';
import { targetFor } from '../src/document/model.ts';
import { quotePassage } from '../src/document/passage.ts';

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
  t.mock.method(globalThis, 'fetch', async (_path: string, options: RequestInit) => {
    if (options.method === 'GET')
      return Response.json({ projects: [{ ...project, name: '已改名', revision: 3 }], user });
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

test('only reading position and selection can differ when advancing a workspace revision', async () => {
  const session = await tex('原文\n结论');
  const base = saveSession(session);
  const [first, last] = session.book.blocks;
  session.place = { index: 1, fraction: 0.25 };
  session.selection = quotePassage({ first, last, start: 0, end: 2, blocks: [first, last] });
  assert.ok(sameWorkspaceContent(base, saveSession(session)));
  assert.ok(!sameWorkspaceContent(base, saveSession(await tex('同长\n不同'))));
  const target = targetFor(first);
  session.notes.push({ id: first.id, quote: first.text, target, body: '修改建议' });
  assert.ok(!sameWorkspaceContent(base, saveSession(session)));
  session.notes = [];
  session.drafts!.save({ target, value: '未完成', start: 0, end: 0 });
  assert.ok(!sameWorkspaceContent(base, saveSession(session)));
  session.drafts!.remove(target);
  session.discussions.open(target).update({ input: '如何解释？' });
  assert.ok(!sameWorkspaceContent(base, saveSession(session)));
});

test('a new selection on another device permits one revision-checked retry, including later keystrokes', async (t) => {
  const session = await tex('第一行');
  const base = saveSession(session);
  const view = saveSession({ ...session, selection: targetFor(session.book.blocks[0]) });
  const queue = new SyncQueue(
    { owner, project, bytes: base },
    () => session,
    () => {},
  );
  t.after(() => queue.stop());
  const latest = { ...project, revision: 2 };
  const attempts: string[] = [];
  const draftCounts: number[] = [];
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (path === '/api/projects') return Response.json({ projects: [latest], user });
    if (options.method === 'GET') {
      session.composition = { index: 0, value: '同步期间又写了一句' };
      queue.change();
      return new Response(Uint8Array.from(view), { headers: { 'X-Project-Revision': '2' } });
    }
    const revision = new Headers(options.headers).get('X-Project-Revision')!;
    draftCounts.push(JSON.parse(new Headers(options.headers).get('X-Project-Summary')!).drafts);
    attempts.push(revision);
    if (revision === '1') return Response.json({ error: '另一台设备已更新' }, { status: 409 });
    return response(Number(revision) + 1);
  });
  session.book.apply(targetFor(session.book.blocks[0]), '改后文字');
  queue.change();
  await queue.flush();
  assert.deepEqual(attempts, ['1', '2', '3']);
  assert.deepEqual(draftCounts, [0, 0, 1]);
  assert.equal(queue.state.phase, 'clean');
  const reopened = await openSession('project.paperalong', queue.binding.bytes);
  assert.equal(reopened.book.blocks[0].text, '改后文字');
  assert.deepEqual(reopened.composition, session.composition);
});

test('a lost save response can be verified without duplicating or overwriting a later save', async (t) => {
  const session = await tex('开头');
  const original = saveSession(session);
  session.book.apply(targetFor(session.book.blocks[0]), '新增文字');
  const saved = saveSession(session);
  const other = saveSession({ ...session, composition: { index: 0, value: '手机上的草稿' } });
  let remote = saved;
  const attempts: string[] = [];
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (path === '/api/projects')
      return Response.json({ projects: [{ ...project, revision: 2 }], user });
    if (options.method === 'GET')
      return new Response(Uint8Array.from(remote), { headers: { 'X-Project-Revision': '2' } });
    const revision = new Headers(options.headers).get('X-Project-Revision')!;
    attempts.push(revision);
    if (attempts.length === 1) throw Error('lost acknowledgement');
    if (revision === '1') return Response.json({ error: '版本已变化' }, { status: 409 });
    return response(3);
  });
  for (const mode of ['retry', 'typed', 'conflict']) {
    attempts.length = 0;
    remote = mode === 'conflict' ? other : saved;
    session.composition = undefined;
    const queue = new SyncQueue(
      { owner, project, bytes: original },
      () => session,
      () => {},
    );
    t.after(() => queue.stop());
    queue.change();
    await assert.rejects(queue.flush(), /连接失败/);
    if (mode !== 'retry') {
      session.composition = { index: 0, value: '继续输入' };
      queue.change();
    }
    if (mode === 'conflict') {
      await assert.rejects(queue.flush(), /版本已变化/);
      assert.equal(queue.state.phase, 'conflict');
      assert.ok(queue.unsaved);
    } else {
      await queue.flush();
      assert.equal(queue.project.revision, mode === 'retry' ? 2 : 3);
      assert.equal(queue.unsaved, false);
      assert.ok(sameWorkspaceContent(queue.binding.bytes, saveSession(session)));
    }
    assert.deepEqual(attempts, mode === 'typed' ? ['1', '1', '2'] : ['1', '1']);
  }
});

test('observing a remote selection advances the revision but a third writer stops the one retry', async (t) => {
  const session = await tex('原文');
  const base = saveSession(session);
  const queue = new SyncQueue(
    { owner, project, bytes: base },
    () => session,
    () => {},
  );
  t.after(() => queue.stop());
  const moved = saveSession({ ...session, place: { index: 0, fraction: 0.7 } });
  const attempts: string[] = [];
  let revision = 2;
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (path === '/api/projects') return Response.json({ projects: [{ ...project, revision }], user });
    if (options.method === 'GET')
      return new Response(Uint8Array.from(moved), {
        headers: { 'X-Project-Revision': String(revision) },
      });
    attempts.push(new Headers(options.headers).get('X-Project-Revision')!);
    return Response.json({ error: '又有更新' }, { status: 409 });
  });
  await queue.observe({ ...project, revision });
  assert.equal(queue.project.revision, 2);
  assert.equal(queue.state.phase, 'clean');
  assert.equal(session.place, undefined);
  revision++;
  session.book.apply(targetFor(session.book.blocks[0]), '电脑');
  queue.change();
  await assert.rejects(queue.flush(), /又有更新/);
  assert.deepEqual(attempts, ['2', '3']);
  assert.ok(queue.unsaved);
  assert.equal(queue.state.phase, 'conflict');
});

test('real changes on another device never allow a stale write, even with equal word counts', async (t) => {
  const session = await tex('原文');
  const bytes = saveSession(session);
  const other = await tex('原文');
  other.book.apply(targetFor(other.book.blocks[0]), '手机');
  const remote = saveSession(other);
  const latest = { ...project, revision: 2 };
  let writes = 0;
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (path === '/api/projects') return Response.json({ projects: [latest], user });
    if (options.method === 'GET')
      return new Response(Uint8Array.from(remote), { headers: { 'X-Project-Revision': '2' } });
    writes++;
    return Response.json({ error: '远端修改' }, { status: 409 });
  });
  const queue = new SyncQueue(
    { owner, project, bytes },
    () => session,
    () => {},
  );
  t.after(() => queue.stop());
  session.place = { index: 0, fraction: 0.5 };
  queue.navigate();
  await queue.flush();
  assert.equal(queue.state.phase, 'changed');
  queue.navigate();
  assert.equal(queue.unsaved, false);
  const desktop = new SyncQueue(
    { owner, project, bytes },
    () => session,
    () => {},
  );
  t.after(() => desktop.stop());
  session.book.apply(targetFor(session.book.blocks[0]), '电脑');
  desktop.change();
  desktop.navigate();
  await assert.rejects(desktop.flush(), /远端修改/);
  assert.equal(desktop.state.phase, 'conflict');
  assert.ok(desktop.unsaved);
  assert.equal(writes, 2);
  assert.equal(session.book.blocks[0].text, '电脑');
});

test('compact upload never copies a different source even if both files have the same size', async () => {
  const previous = saveSession(await tex('a'.repeat(5000)));
  const next = saveSession(await tex('b'.repeat(5000)));
  assert.equal(compact(previous, next).copy, undefined);
  assert.ok(compact(previous, previous).copy);
});
