import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocument } from '../src/document/create.ts';
import { quotePassage, replaceSelection } from '../src/document/passage.ts';
import {
  checkCandidate,
  Manuscript,
  sameTarget,
  targetFor,
  translate,
  type Block,
} from '../src/document/model.ts';
import { openSession, saveSession } from '../src/workspace/session.ts';
import { projectSummary } from '../src/workspace/projects.ts';

const open = (text: string) => openSession('draft.tex', strToU8(text));
const content = (b: Block) => b.text;

test('replace across paragraphs, paste blank lines and undo as one edit', async () => {
  const session = await open('开头甲\n中间\n乙结尾\n下文');
  const { book, discussions } = session;
  const [first, middle, last, next] = book.blocks;
  const quote = targetFor(middle);
  const end = targetFor(last, 1);
  discussions.open(quote).update({ input: '中间批注' });
  discussions.open(end).update({ input: '结尾批注' });
  const cursor = book.replaceRange(first, 2, last, 1, '新🌿\r\n\r\n 后 ');
  assert.deepEqual(book.blocks.map(content), ['开头新🌿', '', ' 后 结尾', '下文']);
  assert.equal(cursor.block, book.blocks[2]);
  assert.equal(cursor.offset, 3);
  assert.equal(book.blocks[0].id, first.id);
  assert.equal(book.blocks[3], next);
  assert.ok(book.lastEdit?.structural);
  for (const edit of book.lastEdit.passages!) discussions.changed(edit);
  const moved = targetFor(cursor.block, 3);
  assert.equal(discussions.find(moved)?.data.input, '结尾批注');
  assert.equal(book.get(middle.id), cursor.block);
  assert.throws(() => book.apply(quote, '不能覆盖'));
  session.selection = targetFor(book.blocks[1]);
  const loaded = await openSession('cloud.paperalong', saveSession(session));
  assert.deepEqual(loaded.book.blocks.map(content), book.blocks.map(content));
  assert.equal(loaded.selection?.block, loaded.book.blocks[1]);
  assert.equal(loaded.discussions.find(targetFor(loaded.book.blocks[2], 3))?.data.input, '结尾批注');
  assert.ok(loaded.discussions.records.find((r) => r.data.input === '中间批注')?.target?.block.readonly);
  assert.equal(loaded.book.dirty, false);
  assert.equal(loaded.book.canUndo, false);
  book.undo();
  for (const edit of book.lastEdit!.passages!) discussions.changed(edit);
  assert.equal(discussions.find(end)?.data.input, '结尾批注');
  assert.deepEqual(book.blocks, [first, middle, last, next]);
  assert.equal(book.dirty, false);
  assert.equal(book.canUndo, false);
  assert.equal(book.redo(), cursor.block);
  assert.equal(book.lastEdit?.after.end, 3);
});

test('Enter after a title, typing, clearing and joining are reversible, including an empty workspace selection', async () => {
  for (const format of ['tex', 'docx'] as const) {
    const file = await createDocument('标题', format);
    const session = await openSession(file.name, file.export(file.blocks, false));
    const { book } = session;
    const [title] = book.blocks;
    const { block, offset } = book.replaceRange(title, 2, title, 2, '\n');
    assert.equal(block.text, '');
    assert.equal(offset, 0);
    assert.equal(block.kind, 'prose');
    assert.equal(book.blocks[0], title);
    book.replaceRange(title, 2, block, 0, '');
    assert.deepEqual(book.blocks, [title]);
    book.undo();
    assert.equal(book.blocks[1], block);
    const filled = book.replaceRange(block, 0, block, 0, ' 写作 ').block;
    const cleared = book.replaceRange(filled, 0, filled, filled.text.length, '').block;
    assert.equal(cleared.text, '');
    const empty = book.replaceRange(title, 0, title, title.text.length, '').block;
    session.selection = targetFor(empty);
    session.notes = [{ target: targetFor(cleared), id: cleared.id, quote: '', body: '补充' }];
    const loaded = await openSession('draft.paperalong', saveSession(session));
    assert.deepEqual(loaded.book.blocks.map(content), ['', '']);
    assert.equal(loaded.selection?.block, loaded.book.blocks[0]);
    assert.equal(loaded.notes[0].target.block, loaded.book.blocks[1]);
    assert.throws(() => book.apply(targetFor(cleared), ''));
  }
});

test('split keeps only anchors in the prefix and suffix; the same range remaps on undo', async () => {
  const { book } = await open('开头结尾');
  const [first] = book.blocks;
  const right = targetFor(first, 2);
  const caret = book.replaceRange(first, 2, first, 2, '\n');
  const [split] = book.lastEdit!.passages!;
  const moved = translate(right, split);
  assert.equal(moved.block, caret.block);
  assert.equal(moved.start, 0);
  assert.equal(moved.original, '结尾');
  assert.equal(translate(targetFor(first, 0, 2), split).block, book.blocks[0]);
  assert.equal(translate(targetFor(first, 1, 3), split).block, first);
  book.undo();
  const back = book.lastEdit!.passages!.reduce(translate, moved);
  assert.ok(sameTarget(back, right));
});

test('typing and deletion respect UTF-16, group consecutive keys and preserve style spans', async () => {
  const file = (await open('甲乙')).book.file;
  file.blocks[0].styles = [{ start: 0, end: 2, bold: true }];
  const book = new Manuscript(file);
  const [first] = book.blocks;
  const one = book.replaceRange(first, 1, first, 1, ' ', true).block;
  assert.throws(() => book.replaceRange(first, 1, first, 1, '过期'));
  const two = book.replaceRange(one, 2, one, 2, '🌱', true).block;
  assert.deepEqual(two.styles, [{ start: 0, end: 5, bold: true }]);
  assert.equal(book.lastEdit!.after.original, '🌱');
  assert.throws(() => book.replaceRange(two, 3, two, 3, '!'));
  assert.throws(() => book.replaceRange(two, 0, two, 0, '\ud800'));
  assert.equal(book.undo(), first);
  assert.equal(book.canUndo, false);
  assert.equal(book.redo(), two);
  const cut = book.replaceRange(two, 2, two, 4, '', true).block;
  book.replaceRange(cut, 1, cut, 2, '', true);
  assert.equal(book.blocks[0].text, '甲乙');
  assert.equal(book.undo(), two);
  assert.equal(book.lastEdit!.after.original, ' 🌱');
});

test('typing beside a field succeeds, attempts to move protected objects or hidden structure fail atomically', async () => {
  const { book } = await open('甲$x$乙\n一\n% 此处隐藏一条注释\n二\n三 % 注释');
  const [first, a, b, c] = book.blocks;
  const left = book.replaceRange(first, 1, first, 1, '前').block;
  const right = book.replaceRange(left, 5, left, 5, '后').block;
  assert.equal(right.text, '甲前$x$后乙');
  assert.equal(right.guards[0].start, 2);
  const stable = book.blocks.slice();
  for (const op of [
    () => book.replaceRange(right, 3, right, 3, '破坏公式'),
    () => book.replaceRange(right, 1, right, 5, '删除公式'),
    () => book.replaceRange(right, 0, right, 0, '\n'),
    () => book.replaceRange(a, 1, b, 0, ''),
    () => book.replaceRange(c, c.text.length, c, c.text.length, '错误'),
    () => book.replaceRange(a, 1, a, 1, '新文\n⟦1⟧'),
    () => book.replaceRange(a, 0, a, 0, 'x'.repeat(12000)),
  ])
    assert.throws(op);
  assert.deepEqual(book.blocks, stable);
  assert.equal(book.undo(), left);
});

test('partial rewrites check the unselected ends before changing history or saving an invalid line', async () => {
  const session = await open('甲乙丙丁');
  const { book } = session;
  book.insertAfter(book.blocks[0], '甲乙丙丁');
  book.beginSession();
  for (const block of book.blocks) {
    const target = targetFor(block, 1, 3);
    const text = '长'.repeat(11999);
    assert.match(checkCandidate(target, text)!, /单行/);
    assert.throws(() => replaceSelection(book, target, text), /单行/);
    assert.throws(() => book.apply(target, text), /单行/);
    assert.equal(checkCandidate(target, text.slice(1)), undefined);
    assert.equal(checkCandidate(target, '短\n' + text.slice(2)), undefined);
  }
  assert.equal(book.dirty, false);
  assert.equal(book.canUndo, false);
  assert.deepEqual(
    (await openSession('draft.paperalong', saveSession(session))).book.blocks.map(content),
    ['甲乙丙丁', '甲乙丙丁'],
  );
  for (const block of book.blocks) {
    const result = replaceSelection(book, targetFor(block, 1, 3), '长'.repeat(11998));
    assert.equal(result.text.length, 12000);
  }
  const saved = await openSession('exact.paperalong', saveSession(session));
  assert.deepEqual(saved.book.blocks.map(content), book.blocks.map(content));
});

test('multiline suggestions count the first and last unselected characters and normalize CRLF', async () => {
  const { book } = await open('保留前三字\n保留后三字');
  const [first, last] = book.blocks;
  const target = quotePassage({ first, last, start: 3, end: 2, blocks: [first, last] });
  const exact = '长'.repeat(11997);
  for (const text of [exact + '多\n', '\n' + exact + '多']) {
    assert.match(checkCandidate(target, text)!, /单行/);
    assert.throws(() => replaceSelection(book, target, text), /单行/);
  }
  for (const text of [exact + '\r\n末', '首\r\n' + exact]) {
    assert.equal(checkCandidate(target, text), undefined);
    replaceSelection(book, target, text);
    assert.equal(Math.max(...book.blocks.map((b) => b.text.length)), 12000);
    book.undo();
    assert.deepEqual(book.blocks, [first, last]);
  }
});

test('older long inserted lines reopen intact and can be split without bypassing character checks', async () => {
  const session = await open('原文');
  session.book.insertAfter(session.book.blocks[0], '补充');
  const files = unzipSync(saveSession(session));
  const meta = JSON.parse(strFromU8(files['workspace.json']));
  const recover = (text: string) => {
    meta.insertions[0].text = text;
    return openSession(
      'old.paperalong',
      zipSync({ ...files, 'workspace.json': strToU8(JSON.stringify(meta)) }, { level: 0 }),
    );
  };
  const long = '前' + '长'.repeat(12000) + '后';
  const draft = await recover(long);
  const line = draft.book.blocks[1];
  assert.equal(line.text, long);
  draft.book.replaceRange(line, 6000, line, 6000, '\n');
  const reopened = await openSession('repaired.paperalong', saveSession(draft));
  assert.equal(reopened.book.blocks.slice(1).map(content).join(''), long);
  const huge = '长'.repeat(32000);
  const large = await recover(huge);
  const item = large.book.blocks[1];
  assert.throws(() => large.book.replaceRange(item, 11111, item, 11111, '加字\n'), /单行/);
  large.book.replaceRange(item, 16000, item, 16000, '\n');
  const partial = await openSession('partial.paperalong', saveSession(large));
  for (const b of partial.book.blocks.slice(1)) partial.book.replaceRange(b, 8000, b, 8000, '\n');
  const fixed = await openSession('fixed.paperalong', saveSession(partial));
  assert.deepEqual(fixed.book.blocks.slice(1).map(content), Array(4).fill('长'.repeat(8000)));
  for (const invalid of [long + '\n', long + '⟦1⟧', '长'.repeat(32001)]) {
    await assert.rejects(recover(invalid), /工作稿/);
  }
});

test('workspace removals validate source text, original indices and structure before replay', async () => {
  const session = await open('第一\n第二\n第三\n$x$');
  const { book } = session;
  book.replaceRange(book.blocks[0], 2, book.blocks[1], 0, '');
  book.replaceRange(book.blocks[1], 0, book.blocks[1], 2, '  ');
  const saved = saveSession(session);
  const opened = await openSession('mobile.paperalong', saved);
  assert.deepEqual(opened.book.blocks.map(content), ['第一第二', '  ', '$x$']);
  const files = unzipSync(saved);
  const data = JSON.parse(strFromU8(files['workspace.json']));
  assert.equal(data.version, 4);
  const deletion = data.edits.at(-1);
  assert.deepEqual(deletion, { originalIndex: 1, before: '第二', after: null });
  for (const edits of [
    [deletion, deletion],
    [{ ...deletion, before: '其他' }],
    [{ ...deletion, originalIndex: 0, before: '第一' }],
    [{ ...deletion, originalIndex: 3, before: '⟦1⟧' }],
    [{ ...deletion, index: 1 }],
  ]) {
    const changed = { ...files, 'workspace.json': strToU8(JSON.stringify({ ...data, edits })) };
    await assert.rejects(openSession('invalid.paperalong', zipSync(changed, { level: 0 })), /工作稿/);
  }
});

test('suggestions may change line breaks, with an exact snapshot required for replacement', async () => {
  const { book } = await open('一\n二');
  const [first, last] = book.blocks;
  const passage = { first, last, start: 0, end: 1, blocks: book.blocks.slice() };
  const t = { ...targetFor(first), passage };
  assert.equal(checkCandidate(targetFor(first), '甲\n乙'), undefined);
  assert.throws(() => book.apply(targetFor(first), '甲\n乙'), /换行/);
  assert.equal(checkCandidate(t, '甲\r\n乙\n丙'), undefined);
  assert.ok(checkCandidate(t, '甲\n \t乙'));
  assert.ok(sameTarget(t, { ...t, block: { ...first } }));
  assert.equal(sameTarget(t, { ...t, passage: { ...passage, blocks: [first, { ...last }] } }), false);
});

test('a replacement can introduce and remove breaks without changing unselected text', async () => {
  const session = await open('前原文后\n不变');
  const { book } = session;
  const pick = targetFor(book.blocks[0], 1, 3);
  replaceSelection(book, pick, '甲\r\n乙');
  assert.deepEqual(book.blocks.map(content), ['前甲', '乙后', '不变']);
  assert.throws(() => replaceSelection(book, pick, '另\n写'), /已变化/);
  const saved = saveSession(session);
  const copy = await openSession('result.paperalong', saved);
  assert.deepEqual(copy.book.blocks.map(content), book.blocks.map(content));
  const files = unzipSync(saved);
  const data = JSON.parse(strFromU8(files['workspace.json']));
  for (const item of [data.edits[0], data.insertions[0]]) {
    const key = 'after' in item ? 'after' : 'text';
    const original = item[key];
    item[key] = '混入\n换行';
    const changed = { ...files, 'workspace.json': strToU8(JSON.stringify(data)) };
    await assert.rejects(openSession('invalid.paperalong', zipSync(changed, { level: 0 })));
    item[key] = original;
  }
  const [first, last] = book.blocks;
  const both = quotePassage({ first, last, start: 1, end: 1, blocks: [first, last] });
  replaceSelection(book, both, '合写');
  assert.deepEqual(book.blocks.map(content), ['前合写后', '不变']);
  book.undo();
  book.undo();
  assert.deepEqual(book.blocks.map(content), ['前原文后', '不变']);
});

test('proposed breaks cannot relocate a field or alter a protected structure', async () => {
  const { book } = await open('前原文后 $x$');
  const block = book.blocks[0];
  for (const b of [
    block,
    { ...block, guards: [], noInsert: true },
    { ...block, kind: 'cell' as const, guards: [], cell: { table: 1, row: 1, col: 1 } },
  ]) {
    assert.ok(checkCandidate(targetFor(b, 1, 3), '甲\n乙'));
  }
  assert.throws(() => replaceSelection(book, targetFor(block, 1, 3), '甲\n乙'), /受保护/);
  assert.equal(book.canUndo, false);
});

test('cross-paragraph AI discussions resume the exact span or stay archived if edited', async () => {
  const session = await open('开甲\n乙\n丙尾');
  const { book, discussions } = session;
  const quote = (blocks: Block[]) =>
    quotePassage({ first: blocks[0], start: 1, last: blocks[2], end: 1, blocks: blocks.slice() });
  session.selection = quote(book.blocks);
  discussions.open(session.selection).update({ proposal: '新甲\n新丙' });
  const bytes = saveSession(session);
  const loaded = await openSession('copy.paperalong', bytes);
  assert.ok(sameTarget(loaded.selection, quote(loaded.book.blocks)));
  assert.equal(projectSummary(loaded).pending, 1);
  assert.equal(loaded.discussions.find(quote(loaded.book.blocks))?.data.proposal, '新甲\n新丙');
  const files = unzipSync(bytes);
  const data = JSON.parse(strFromU8(files['workspace.json']));
  const anchor = data.chats[0].anchor;
  assert.ok(anchor.archived);
  for (const passage of [
    { ...anchor.passage, start: -1 },
    { ...anchor.passage, end: 2 },
    { ...anchor.passage, lastIndex: 0 },
    { ...anchor.passage, lastIndex: 99 },
  ]) {
    const chats = [{ ...data.chats[0], anchor: { ...anchor, passage } }];
    const changed = { ...files, 'workspace.json': strToU8(JSON.stringify({ ...data, chats })) };
    await assert.rejects(openSession('tampered.paperalong', zipSync(changed, { level: 0 })), /工作稿/);
  }
  const middle = book.blocks[1];
  book.replaceRange(middle, 0, middle, 1, '替换');
  const stale = await openSession('stale.paperalong', saveSession(session));
  assert.equal(projectSummary(session).pending, 0);
  assert.equal(projectSummary(stale).pending, 0);
  const target = stale.discussions.records[0].target!;
  assert.equal(target.original, '甲\n乙\n丙');
  assert.ok(target.block.readonly);
  assert.equal(target.passage, undefined);
});

test('cross-paragraph notes, drafts and selection reopen by exact anchors and retire after an edit', async () => {
  const session = await open('甲乙\n丙丁\n戊己');
  const { book, drafts, notes } = session;
  const target = (blocks: Block[], lastIndex: number) =>
    quotePassage({
      first: blocks[0],
      start: 1,
      last: blocks[lastIndex],
      end: 1,
      blocks: blocks.slice(0, lastIndex + 1),
    });
  const one = target(book.blocks, 1),
    two = target(book.blocks, 2);
  session.selection = two;
  notes.push({ id: two.block.id, target: two, quote: two.original, body: '保留批注' });
  drafts!.save({ target: one, value: '替换一', start: 1, end: 2 });
  drafts!.save({ target: two, value: '替换二', start: 0, end: 1 });
  const bytes = saveSession(session);
  const loaded = await openSession('mobile.paperalong', bytes);
  const reopened = target(loaded.book.blocks, 2);
  assert.ok(sameTarget(loaded.notes[0].target, reopened));
  assert.ok(sameTarget(loaded.selection, reopened));
  assert.equal(loaded.drafts!.find(reopened)?.value, '替换二');
  assert.equal(loaded.drafts!.find(target(loaded.book.blocks, 1))?.value, '替换一');
  const files = unzipSync(bytes);
  const data = JSON.parse(strFromU8(files['workspace.json']));
  assert.equal(data.version, 4);
  assert.deepEqual(data.selection, {
    archived: false,
    index: 0,
    quote: two.original,
    passage: { start: 1, end: 1, lastIndex: 2 },
  });
  for (const patch of [
    { selection: { ...data.selection, start: 0 } },
    { selection: { ...data.selection, archived: true } },
    { notes: [{ ...data.notes[0], anchor: { ...data.selection, quote: '错误' } }] },
    { drafts: [data.drafts[0], data.drafts[0]] },
    { version: 3 },
  ]) {
    const changed = { ...files, 'workspace.json': strToU8(JSON.stringify({ ...data, ...patch })) };
    await assert.rejects(openSession('invalid.paperalong', zipSync(changed, { level: 0 })), /工作稿/);
  }
  book.replaceRange(book.blocks[1], 0, book.blocks[1], 1, '更新');
  const stale = await openSession('archived.paperalong', saveSession(session));
  assert.equal(stale.selection, undefined);
  assert.equal(stale.notes[0].target.original, two.original);
  assert.ok(stale.notes[0].target.block.readonly);
  assert.ok(stale.drafts!.items.every((d) => d.target.block.readonly));
});

test('pending writing validates an optional cursor in edited text, excluding guard interiors and surrogate pairs', async () => {
  const session = await open('A$x$B');
  const first = session.book.blocks[0];
  session.book.replaceRange(first, 0, first, 0, '🌱新增');
  session.composition = { index: 0, value: '补充', offset: 8 };
  const bytes = saveSession(session);
  const loaded = await openSession('mobile.paperalong', bytes);
  assert.deepEqual(loaded.composition, session.composition);
  const files = unzipSync(bytes);
  const data = JSON.parse(strFromU8(files['workspace.json']));
  for (const offset of [1, 6, 7, -1, 1.5, 99]) {
    const composition = { ...session.composition, offset };
    assert.throws(() => saveSession({ ...session, composition }), /工作稿/);
    const changed = { ...files, 'workspace.json': strToU8(JSON.stringify({ ...data, composition })) };
    await assert.rejects(openSession('invalid.paperalong', zipSync(changed, { level: 0 })), /工作稿/);
  }
});
