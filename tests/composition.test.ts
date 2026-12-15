import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { openHeadlessDocument, TreeDocumentStore, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { blankDocumentBytes } from '@docx-editor.dev/core/automation';
import { createDocument } from '../src/document/create.ts';
import { Manuscript, targetFor, type Block } from '../src/document/model.ts';
import { readTex } from '../src/document/tex.ts';
import { readWord } from '../src/document/word.ts';
import { openSession, saveSession } from '../src/workspace/session.ts';

const text = (b: Block) => b.text;
const xml = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)['word/document.xml']);

test('title-only documents and multiline prose start without filler in both formats', async () => {
  for (const format of ['docx', 'tex'] as const) {
    const file = await createDocument('  论文/一  ', format);
    assert.equal(file.name, '论文_一.' + format);
    assert.deepEqual(file.blocks.map(text), ['论文/一']);
    assert.equal(file.blocks[0].kind, 'title');
    const book = new Manuscript(file);
    book.insertAfter(book.blocks[0], '首段\r\n\r\n  次段  ');
    const reopened = await openSession(file.name, book.export());
    assert.deepEqual(reopened.book.blocks.map(text), ['论文/一', '首段', '', '  次段  ']);
    assert.equal(reopened.book.blocks[1].kind, 'prose');
    const second = await createDocument('标题', format, '一段\n另外一段');
    assert.deepEqual(second.blocks.map(text), ['标题', '一段', '另外一段']);
  }
  await assert.rejects(createDocument('  ', 'tex'));
  await assert.rejects(createDocument('标题', 'docx', '⟦1⟧'));
});

test('new manuscripts retain blank lines, whitespace-only lines and indentation through edits and saves', async () => {
  for (const format of ['docx', 'tex'] as const) {
    const file = await createDocument('论文', format, '\r\n  第一行  \n\n  \n　结尾\n');
    const initial = ['论文', '', '  第一行  ', '', '  ', '　结尾', ''];
    assert.deepEqual(file.blocks.map(text), initial);
    const session = await openSession(file.name, file.export(file.blocks, false));
    const { book } = session;
    const blank = book.blocks[4];
    book.replaceRange(blank, 1, blank, 1, '空行中输入');
    book.insertAfter(book.blocks.at(-1)!, '新内容\n\n  尾行  \n');
    const expected = [...initial, '新内容', '', '  尾行  ', ''];
    expected[4] = ' 空行中输入 ';
    const saved = await openSession('文稿.paperalong', saveSession(session));
    assert.deepEqual(saved.book.blocks.map(text), expected);
    for (const tracked of format === 'docx' ? [false, true] : [false]) {
      const copy = await openSession(file.name, saved.book.export(tracked));
      assert.deepEqual(copy.book.blocks.map(text), expected);
    }
  }
});

test('a blank Word template can be opened, filled and undone without changing the original file', async () => {
  const bytes = blankDocumentBytes();
  const session = await openSession('空白.docx', bytes);
  const { book } = session;
  assert.deepEqual(book.blocks.map(text), ['']);
  const [empty] = book.blocks;
  book.replaceRange(empty, 0, empty, 0, '第一行\n\n  第二行');
  const loaded = await openSession('空白.paperalong', saveSession(session));
  assert.deepEqual(readWord('已写.docx', loaded.book.export()).blocks.map(text), [
    '第一行',
    '',
    '  第二行',
  ]);
  book.undo();
  assert.deepEqual(book.export(), bytes);
});

test('insertion, edits and removal keep undo and restore tied to identity', async () => {
  const file = await createDocument('研究', 'tex', '前文\n后文');
  const book = new Manuscript(file);
  const [title, first, last] = book.blocks;
  const original = book.export();
  const inserted = book.insertAfter(first, '甲\n乙');
  assert.equal(book.lastEdit!.structural, true);
  assert.equal(book.get(last.id), last);
  assert.equal(book.dirty, true);
  assert.equal(book.undo(), first);
  assert.deepEqual(book.export(), original);
  assert.equal(book.dirty, false);
  assert.equal(book.redo(), inserted);
  book.markSaved();
  const revised = book.apply(targetFor(inserted), '甲修订');
  assert.throws(() => book.insertAfter(inserted, '过期请求'));
  book.restore(revised);
  assert.equal(book.get(inserted.id), first);
  assert.equal(book.undo(), revised);
  assert.equal(book.undo(), inserted);
  assert.equal(book.dirty, false);
  book.apply(targetFor(last), '后文加长');
  assert.equal(book.canRedo, false);
  book.restore(book.get(last.id));
  assert.equal(book.dirty, false);
  book.insertAfter(title, '更前');
  book.insertAfter(inserted, '更后');
  assert.deepEqual(book.blocks.map(text), ['研究', '更前', '前文', '甲', '更后', '乙', '后文']);
  for (const invalid of ['   ', 'x'.repeat(12001), 'a\n⟦2⟧', 'a\n\u0000']) {
    assert.throws(() => book.insertAfter(first, invalid));
  }
  assert.equal(book.blocks.length, 7);
});

test('TeX inserts after the title, trailing comments and commands; new prose remains literal', async () => {
  const source = [
    '\\title{Study}',
    '\\author{Author}',
    '\\begin{document}',
    '\\maketitle',
    '\\section{Main} % note',
    'Data $x$.',
    '\\end{document}',
  ].join('\r\n');
  const book = new Manuscript(readTex('test.tex', strToU8(source)));
  const [title, heading, body] = book.blocks;
  book.insertAfter(heading, '25% #1 $5 & A_B\\input{private}');
  book.insertAfter(title, '正文');
  book.apply(targetFor(body), 'Revised ⟦1⟧.');
  const result = strFromU8(book.export());
  assert.match(result, /\\maketitle\r\n\r\n正文\r\n\r\n\\section/);
  assert.ok(
    result.includes('% note\r\n\r\n25\\% \\#1 \\$5 \\& A\\_B\\textbackslash{}input\\{private\\}'),
  );
  assert.ok(!result.includes('\\input{private}'));
  assert.ok(result.includes('Revised $x$.\r\n\\end{document}'));
});

test('Word additions have native revision marks, survive acceptance and undo cleanly on rejection', async () => {
  for (const body of ['', '原文\n结语']) {
    const file = await createDocument('标题', 'docx', body);
    const book = new Manuscript(file);
    book.insertAfter(book.blocks[0], '甲 <讨论> & 乙\n段二');
    if (body) book.apply(targetFor(book.blocks[3]), '修改原文');
    book.insertAfter(book.blocks.at(-1)!, '[1] 参考资料');
    const tracked = book.export(true);
    assert.match(xml(tracked), /<w:rPr><w:ins /);
    assert.match(xml(tracked), /&lt;讨论&gt; &amp;/);
    for (const op of ['rejectAllRevisions', 'acceptAllRevisions'] as const) {
      const opened = openHeadlessDocument(tracked);
      assert.ok(opened.ok);
      const store = new TreeDocumentStore(opened.view.currentPackage());
      assert.ok(
        store.transact((ctx) => {
          ctx.apply({ op });
        }).ok,
      );
      const bytes = writeOoxmlPackage(store.package);
      const resolved = readWord('resolved.docx', bytes);
      assert.deepEqual(
        resolved.blocks.map(text),
        (op === 'rejectAllRevisions' ? file : book).blocks.map(text),
      );
      assert.equal(resolved.blocks[0].kind, 'title');
      assert.equal((xml(bytes).match(/<w:p[ >]/g) ?? []).length, resolved.blocks.length);
    }
  }
});

test('new Word paragraphs keep neighboring fields and table cells intact across private saves', async () => {
  const data = new Uint8Array(readFileSync('public/canopy.docx'));
  const session = await openSession('paper.docx', data);
  const { book } = session;
  const cell = book.blocks.find((b) => b.cell)!;
  const field = book.blocks.find((b) => b.guards.some((g) => g.type === 'cite'))!;
  assert.throws(() => book.insertAfter(cell, '不应出现在表格里'));
  const inserted = book.insertAfter(field, '新段落');
  book.apply(targetFor(inserted), '新段落修订');
  book.apply(targetFor(cell), '表格内容');
  session.selection = targetFor(book.get(inserted.id));
  session.composition = {
    index: book.blocks.indexOf(session.selection.block),
    value: '还在写的\n下一段',
  };
  const reopened = await openSession('draft.paperalong', saveSession(session));
  assert.deepEqual(reopened.book.blocks.map(text), book.blocks.map(text));
  assert.deepEqual(reopened.composition, session.composition);
  assert.equal(reopened.selection!.block, reopened.book.blocks[session.composition.index]);
  const tracked = xml(reopened.book.export(true));
  assert.match(tracked, /SEQ Table/);
  assert.match(tracked, /新段落修订/);
  assert.doesNotMatch(tracked, /还在写/);
  assert.deepEqual(
    readWord('clean.docx', reopened.book.export()).blocks.map(text),
    book.blocks.map(text),
  );
});

test('multi-device resume retains composition, draft and chat; detached records stay archived', async () => {
  const session = await openSession('title.tex', strToU8('前文\n后文'));
  const { book, discussions, drafts } = session;
  const paragraph = book.insertAfter(book.blocks[0], '持续写作');
  const target = targetFor(paragraph, 2, 4);
  drafts!.save({ target, value: '续写', start: 1, end: 2 });
  discussions.open(target).update({ input: '润色' });
  session.notes.push({ id: paragraph.id, target, quote: '写作', body: '待办' });
  session.selection = target;
  session.composition = { index: 1, value: '另有一段\n还没有写完' };
  const saved = saveSession(session);
  const reopened = await openSession('a.paperalong', saved);
  assert.equal(reopened.selection!.block, reopened.book.blocks[1]);
  assert.equal(reopened.notes[0].target.block, reopened.book.blocks[1]);
  assert.equal(reopened.discussions.find(reopened.selection)!.data.input, '润色');
  assert.equal(reopened.drafts!.find(reopened.selection!)!.value, '续写');
  assert.deepEqual(reopened.composition, session.composition);
  assert.equal(reopened.book.canUndo, false);
  assert.equal(reopened.book.dirty, false);
  book.undo();
  session.composition = undefined;
  const archived = await openSession('b.paperalong', saveSession(session));
  assert.equal(archived.selection, undefined);
  assert.equal(archived.book.blocks.length, 2);
  for (const t of [
    archived.notes[0].target,
    archived.drafts!.items[0].target,
    archived.discussions.records[0].target!,
  ]) {
    assert.equal(t.original, '写作');
    assert.ok(t.block.readonly);
    assert.throws(() => archived.book.apply(t, '过期'));
  }
});

test('invalid structure and composition cannot be loaded into a different paragraph', async () => {
  const session = await openSession('paper.tex', strToU8('一\n二'));
  session.book.insertAfter(session.book.blocks[0], '新增');
  const parts = unzipSync(saveSession(session));
  const manifest = JSON.parse(strFromU8(parts['workspace.json']));
  assert.equal(manifest.version, 4);
  for (const change of [
    { version: 3 },
    { insertions: [{ index: 0, text: '开头' }] },
    { insertions: [{ index: 1, text: '⟦1⟧' }] },
    { insertions: [{ index: 3, text: '越界' }] },
    { insertions: [...manifest.insertions, ...manifest.insertions] },
    { edits: [{ index: 1, before: '新增', after: '改写' }] },
    { composition: { index: 99, value: '正文' } },
    { composition: { index: 1, value: '' } },
    { composition: { index: 1, value: '正文', relocated: true, offset: 1 } },
    { composition: { index: 1, value: '正文', relocated: 'yes' } },
    { composition: { index: 1, value: 'a'.repeat(32001) } },
    { autoSearch: 'yes' },
  ]) {
    const data = zipSync(
      { ...parts, 'workspace.json': strToU8(JSON.stringify({ ...manifest, ...change })) },
      { level: 0 },
    );
    await assert.rejects(openSession('tampered.paperalong', data), /工作稿/);
  }
});
