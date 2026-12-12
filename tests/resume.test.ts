import { test } from 'node:test';
import assert from 'node:assert/strict';
import { targetFor, type Target } from '../src/document/model.ts';
import { resumeItems } from '../src/workspace/resume.ts';
import { openSession, saveSession, type Note } from '../src/workspace/session.ts';

const setup = () => openSession('test.tex', new TextEncoder().encode('夏季。夏季。\n第二段。'));
const draft = (target: Target, value: string) => ({
  target,
  value,
  start: value.length,
  end: value.length,
});
const note = (target: Target, body: string): Note => ({
  target,
  body,
  id: target.block.id,
  quote: target.original,
});

test('resume prioritizes the selected range and keeps separate suggestions and note targets after reopening', async () => {
  const session = await setup();
  const { book, discussions, drafts } = session;
  const first = targetFor(book.blocks[0], 0, 2),
    second = targetFor(book.blocks[0], 3, 5);
  session.selection = targetFor(book.blocks[0], 0, 2);
  session.composition = { index: 1, value: '准备继续写的新段落' };
  drafts!.save(draft(first, '旧草稿'));
  drafts!.save(draft(second, ''));
  discussions.open(first).update({ proposal: '夏天' });
  discussions.create('另一种表述');
  discussions.open(first).update({ proposal: '夏日' });
  session.notes = [note(first, '重新考虑'), note(second, '可否精简')];
  for (const s of [session, await openSession('saved.paperalong', saveSession(session))]) {
    const items = resumeItems(s);
    assert.deepEqual(
      items.map((i) => i.kind),
      ['draft', 'composition', 'draft', 'proposal', 'proposal', 'note', 'note'],
    );
    assert.deepEqual(
      items.map((i) => i.current),
      [true, false, false, true, true, false, true],
    );
    const [a, b, c, d, e, f] = items;
    assert.ok(a.kind === 'draft' && a.draft.value === '旧草稿');
    assert.ok(b.kind === 'composition' && b.target.block === s.book.blocks[1]);
    assert.ok(c.kind === 'draft' && c.draft.value === '');
    assert.ok(d.kind === 'proposal' && d.entry.room === s.discussions.current);
    assert.ok(e.kind === 'proposal' && e.entry.room !== s.discussions.current);
    assert.ok(f.kind === 'note' && f.note === s.notes[1]);
    assert.equal(s.drafts!.items[0].target.start, 3);
  }
});

test('resume excludes example suggestions, unsent questions and detached or changed passages', async () => {
  const session = await setup();
  const { book, discussions, drafts } = session;
  const source = targetFor(book.blocks[0]);
  discussions.open(source, true).update({ input: '预设建议' });
  discussions.open().update({ input: '自由讨论' });
  discussions.open(targetFor(book.blocks[1])).update({ input: '还没发送' });
  assert.deepEqual(resumeItems(session), []);
  const inserted = targetFor(book.insertAfter(source.block, '第三段。'));
  discussions.open(inserted).update({ proposal: '建议' });
  drafts!.save(draft(inserted, '待续'));
  session.notes.push(note(inserted, '想法'));
  assert.equal(resumeItems(session).length, 3);
  book.undo();
  assert.deepEqual(resumeItems(session), []);
  book.redo();
  book.apply(inserted, '已改动。');
  drafts!.changed(book.lastEdit!);
  discussions.changed(book.lastEdit!);
  assert.deepEqual(resumeItems(session), []);
  const reopened = await openSession('saved.paperalong', saveSession(session));
  assert.deepEqual(resumeItems(reopened), []);
  assert.equal(reopened.notes.length, 1);
  assert.ok(reopened.drafts!.items.length);
});
