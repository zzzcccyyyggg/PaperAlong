import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { strToU8, strFromU8, unzipSync, zipSync } from 'fflate';
import { MAX_SELECTION, targetFor, type Target } from '../src/document/model.ts';
import { openSession, saveSession } from '../src/workspace/session.ts';

const tex = '夏季。夏季。夏季。\n数据 $x$ 参见 \\cite{one}。';
const setup = () => openSession('稿件.tex', strToU8(tex));
const draft = (target: Target, value: string) => ({
  target,
  value,
  start: value.length,
  end: value.length,
});
const manifest = (data: Uint8Array) => JSON.parse(strFromU8(unzipSync(data)['workspace.json']));

test('writing drafts track exact source ranges and textarea selections independently', async () => {
  const session = await setup();
  const drafts = session.drafts!;
  const block = session.book.blocks[0];
  const one = targetFor(block, 0, 2),
    two = targetFor(block, 3, 5);
  assert.equal(drafts.revision, 0);
  drafts.save(draft(one, '未写完'));
  drafts.save(draft(two, ''));
  assert.equal(drafts.find(targetFor(block, 3, 5))?.value, '');
  assert.equal(drafts.find(targetFor(block)), undefined);
  drafts.save({ ...draft(one, '未写完'), start: 1 });
  assert.equal(drafts.items.length, 2);
  assert.equal(drafts.find(one)?.start, 1);
  assert.equal(drafts.revision, 3);
  drafts.save({ ...draft(one, '未写完'), start: 1 });
  drafts.remove(targetFor(block, 6, 8));
  assert.equal(drafts.revision, 3);
  assert.throws(() => drafts.save(draft(one, '长'.repeat(2 * MAX_SELECTION + 1))));
  assert.equal(drafts.find(one)?.value, '未写完');
  drafts.remove(one);
  assert.equal(drafts.find(one), undefined);
  assert.equal(drafts.revision, 4);
  assert.equal(session.book.dirty, false);
  assert.equal(session.book.canUndo, false);
});

test('non-overlapping drafts move with edits, while overlaps stay archived even through undo and reload', async () => {
  const session = await setup();
  const { book } = session;
  const drafts = session.drafts!;
  const block = book.blocks[0];
  const live = targetFor(block, 6, 8),
    overlap = targetFor(block, 3, 5);
  drafts.save(draft(live, '第三处'));
  drafts.save(draft(overlap, '第二处'));
  book.apply(overlap, '这个夏季');
  drafts.changed(book.lastEdit!);
  assert.equal(drafts.find(targetFor(book.blocks[0], 8, 10))?.value, '第三处');
  const archived = drafts.items[0];
  assert.ok(archived.target.block.readonly);
  assert.throws(() => drafts.save(archived));
  book.undo();
  drafts.changed(book.lastEdit!);
  assert.equal(drafts.find(live)?.value, '第三处');
  assert.equal(drafts.find(overlap), undefined);
  assert.throws(() => book.apply(archived.target, archived.value));
  book.redo();
  drafts.changed(book.lastEdit!);
  const reopened = await openSession('保存.paperalong', saveSession(session));
  const saved = reopened.drafts!;
  assert.equal(saved.find(targetFor(reopened.book.blocks[0], 8, 10))?.value, '第三处');
  assert.equal(saved.items[0].value, '第二处');
  assert.notEqual(saved.items[0].target.block, reopened.book.blocks[0]);
  assert.throws(() => reopened.book.apply(saved.items[0].target, '错误覆盖'));
  saved.remove(saved.items[0].target);
  assert.equal(saved.items.length, 1);
});

test('unfinished text, missing guards and UTF-16 positions survive private workspaces only', async () => {
  const session = await setup();
  const first = targetFor(session.book.blocks[0]);
  const target = targetFor(session.book.blocks[1]);
  const value = '新🌳\n未完成';
  session.drafts!.save(draft(first, ''));
  session.drafts!.save({ target, value, start: 1, end: 3 });
  const bytes = saveSession(session);
  assert.equal(manifest(bytes).version, 3);
  assert.equal(strFromU8(unzipSync(bytes)['source.tex']), tex);
  const loaded = await openSession('草稿.paperalong', bytes);
  const d = loaded.drafts!;
  const current = d.find(targetFor(loaded.book.blocks[1]))!;
  assert.equal(current.value, value);
  assert.equal(current.value.slice(current.start, current.end), '🌳');
  assert.equal(d.items[1].value, '');
  assert.throws(() => loaded.book.apply(current.target, current.value));
  assert.equal(strFromU8(loaded.book.export()), tex);
  assert.equal(loaded.discussions.records.length, 0);
  d.remove(current.target);
  d.remove(d.items[0].target);
  const clean = manifest(saveSession(loaded));
  assert.equal(clean.version, 2);
  assert.equal(clean.drafts, undefined);
});

test('a table draft never enters plain or tracked DOCX exports', async () => {
  const bytes = new Uint8Array(readFileSync('public/canopy.docx'));
  const session = await openSession('示例.docx', bytes);
  const cell = session.book.blocks.find((block) => block.cell && !block.readonly)!;
  session.drafts!.save(draft(targetFor(cell), '仅工作稿可见'));
  assert.deepEqual(session.book.export(), bytes);
  session.book.apply(targetFor(session.book.blocks[4]), '已经确认的改动。');
  session.drafts!.changed(session.book.lastEdit!);
  const loaded = await openSession('手机.paperalong', saveSession(session));
  const restoredCell = loaded.book.blocks.find((block) => block.cell && !block.readonly)!;
  assert.equal(loaded.drafts!.find(targetFor(restoredCell))?.value, '仅工作稿可见');
  for (const tracked of [false, true]) {
    const xml = strFromU8(unzipSync(loaded.book.export(tracked))['word/document.xml']);
    assert.match(xml, /已经确认/);
    assert.doesNotMatch(xml, /仅工作稿可见/);
  }
});

test('v1 and v2 open without drafts, malformed draft anchors and cursors fail closed', async () => {
  const session = await setup();
  session.drafts!.save(draft(targetFor(session.book.blocks[0]), '草稿'));
  const bytes = saveSession(session);
  const files = unzipSync(bytes);
  const meta = manifest(bytes);
  const load = (patch: object) =>
    openSession(
      '保存.paperalong',
      zipSync(
        { ...files, 'workspace.json': strToU8(JSON.stringify({ ...meta, ...patch })) },
        { level: 0 },
      ),
    );
  for (const version of [1, 2]) {
    const loaded = await load({ version, drafts: undefined });
    assert.equal(loaded.drafts!.items.length, 0);
  }
  assert.equal((await load({ version: 2 })).drafts!.items[0].value, '草稿');
  const good = meta.drafts[0];
  for (const drafts of [
    null,
    undefined,
    {},
    [],
    [good, good],
    [{ ...good, value: 5 }],
    [{ ...good, value: 'x'.repeat(12001) }],
    [{ ...good, start: -1 }],
    [{ ...good, start: 1.5 }],
    [{ ...good, start: 2, end: 1 }],
    [{ ...good, end: 3 }],
    [{ ...good, anchor: { ...good.anchor, quote: '冒用' } }],
    [{ ...good, anchor: { ...good.anchor, archived: true } }],
    [{ ...good, anchor: { ...good.anchor, index: 99 } }],
  ]) {
    await assert.rejects(load({ drafts }), /工作稿/);
  }
});
