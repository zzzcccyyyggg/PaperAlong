import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { openHeadlessDocument, TreeDocumentStore, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { createDocument } from '../src/document/create.ts';
import { Manuscript, type Block } from '../src/document/model.ts';
import { readTex } from '../src/document/tex.ts';
import { readWord } from '../src/document/word.ts';

const text = (b: Block) => b.text;
const xml = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)['word/document.xml']);

function verifyWord(book: Manuscript) {
  const tracked = book.export(true);
  for (const bytes of [book.export(), tracked]) {
    assert.deepEqual(readWord('saved.docx', bytes).blocks.map(text), book.blocks.map(text));
  }
  for (const op of ['rejectAllRevisions', 'acceptAllRevisions'] as const) {
    const opened = openHeadlessDocument(tracked);
    assert.ok(opened.ok);
    const store = new TreeDocumentStore(opened.view.currentPackage());
    assert.ok(
      store.transact((ctx) => {
        ctx.apply({ op });
      }).ok,
    );
    const resolved = writeOoxmlPackage(store.package);
    const expected = op === 'rejectAllRevisions' ? book.file : book;
    assert.deepEqual(readWord('resolved.docx', resolved).blocks.map(text), expected.blocks.map(text));
    assert.equal(xml(resolved).match(/<w:p[ >]/g)?.length, expected.blocks.length);
  }
  return xml(tracked);
}

test('DOCX merges, splits and joins across several paragraphs resolve natively in both directions', async () => {
  const file = await createDocument('Study', 'docx', 'One\nTwo\nThree\nLast');
  for (const value of ['', 'replaced', 'split\nline', 'split\n\nline', '\n\n\n']) {
    const book = new Manuscript(file);
    book.replaceRange(book.blocks[1], 1, book.blocks[3], 2, value);
    const revision = verifyWord(book);
    assert.match(revision, /<w:rPr><w:del /);
    assert.match(revision, /<w:delText[^>]*>Two/);
  }
});

test('full manuscript paste keeps the title mark, native revision history and protected structures', async () => {
  const file = await createDocument('原题', 'docx', '第一行\n第二行\n第三行');
  for (const value of ['新题\n一行', '标题\n\n末行\n', '新标题\n  甲\n\n乙\n丙']) {
    const book = new Manuscript(file);
    const [first, second] = book.blocks;
    const last = book.blocks.at(-1)!;
    book.replaceRange(first, 0, last, last.text.length, value);
    assert.equal(book.blocks[0].kind, 'title');
    assert.equal(book.blocks[1].id, second.id);
    assert.deepEqual(book.blocks.map(text), value.split('\n'));
    verifyWord(book);
    book.undo();
    assert.deepEqual(book.blocks.map(text), file.blocks.map(text));
    book.redo();
    assert.deepEqual(book.blocks.map(text), value.split('\n'));
  }
  const locked = new Manuscript(readTex('稿件.tex', strToU8('\\title{标题}\n内容 $x$\n文末')));
  const [first, , last] = locked.blocks;
  assert.throws(() => locked.replaceRange(first, 0, last, last.text.length, '标题\n覆盖公式\n文末'));
  assert.equal(locked.canUndo, false);
});

test('select-all cut and title replacement preserve one body mark and support pasting the paper back', async () => {
  for (const format of ['docx', 'tex'] as const) {
    const file = await createDocument('原题', format, '开头\n第二行\n\n结尾');
    for (const value of ['', '标题已换']) {
      const book = new Manuscript(file);
      const first = book.blocks[0],
        last = book.blocks.at(-1)!;
      const caret = book.replaceRange(first, 0, last, last.text.length, value);
      assert.deepEqual(book.blocks.map(text), [value, '']);
      assert.equal(caret.block, book.blocks[0]);
      assert.equal(caret.offset, value.length);
      if (format === 'docx') verifyWord(book);
      else assert.deepEqual(readTex(file.name, book.export()).blocks.map(text), [value, '']);
      const back = book.replaceRange(
        caret.block,
        0,
        caret.block,
        value.length,
        '原题\n开头\n第二行\n\n结尾',
      );
      assert.equal(back.block, book.blocks.at(-1));
      assert.deepEqual(book.blocks.map(text), file.blocks.map(text));
      if (format === 'docx') verifyWord(book);
      book.undo();
      assert.deepEqual(book.blocks.map(text), [value, '']);
      book.undo();
      assert.deepEqual(book.blocks.map(text), file.blocks.map(text));
      book.redo();
      const heading = book.blocks[0];
      const body = book.replaceRange(heading, value.length, heading, value.length, '\n');
      assert.equal(body.block, book.blocks[1]);
      assert.deepEqual(book.blocks.map(text), [value, '']);
    }
  }
});

test('a blank or text inserted after a title can be joined into the first native body line', async () => {
  const file = await createDocument('标题', 'docx', '第一行\n第二行');
  for (const prefix of ['', '新内容']) {
    const book = new Manuscript(file);
    const [title, body] = book.blocks;
    const line = book.replaceRange(title, 2, title, 2, '\n' + prefix).block;
    const caret = book.replaceRange(line, prefix.length, body, 0, '');
    assert.equal(caret.block.id, body.id);
    assert.equal(caret.offset, prefix.length);
    assert.deepEqual(book.blocks.map(text), ['标题', prefix + '第一行', '第二行']);
    if (prefix) verifyWord(book);
    else assert.deepEqual(book.export(true), file.export(file.blocks, false));
    book.undo();
    assert.deepEqual(book.blocks.map(text), ['标题', prefix, '第一行', '第二行']);
    const last = book.blocks.at(-1)!;
    book.replaceRange(title, 0, last, last.text.length, '');
    assert.deepEqual(book.blocks.map(text), ['', '']);
    assert.equal(book.blocks[1].id, body.id);
    verifyWord(book);
  }
});

test('DOCX clearing, inserting and retyping blank lines keeps document structure', async () => {
  const file = await createDocument('Study', 'docx', 'One\nTwo\nThree');
  for (const value of ['', '\n', '\n\n', '   ']) {
    const book = new Manuscript(file);
    book.replaceRange(book.blocks[1], 0, book.blocks[3], 5, value);
    verifyWord(book);
    const reopened = new Manuscript(readWord('saved.docx', book.export()));
    reopened.replaceRange(reopened.blocks[1], 0, reopened.blocks[1], 0, 'Now');
    verifyWord(reopened);
  }
});

test('DOCX refuses joins over otherwise invisible anchors, layout gaps and sections', async () => {
  const file = await createDocument('Study', 'docx', 'One\nTwo');
  const bytes = file.export(file.blocks, false);
  for (const extra of [
    '<w:p/>',
    '<w:p><w:pPr><w:sectPr/></w:pPr></w:p>',
    '<w:bookmarkStart w:id="0" w:name="ref"/><w:bookmarkEnd w:id="0"/>',
  ]) {
    const files = unzipSync(bytes);
    files['word/document.xml'] = strToU8(xml(bytes).replace('One</w:t></w:r></w:p>', '$&' + extra));
    const book = new Manuscript(readWord('gap.docx', zipSync(files)));
    assert.throws(() => book.replaceRange(book.blocks[1], 3, book.blocks[2], 0, ''));
  }
});

test('TeX merges remove source lines, preserving commands, CRLF, empty lines and comments', () => {
  const source =
    '\\title{Study} % title\r\n\\begin{document}\r\n\\maketitle\r\nOne\r\n  Two\r\n\r\nThree\r\n% comment\r\nLast\r\n\\end{document}';
  const book = new Manuscript(readTex('draft.tex', strToU8(source)));
  const [title, one, , three, last] = book.blocks;
  assert.throws(() => book.replaceRange(three, 1, last, 2, ''));
  book.replaceRange(one, 1, three, 2, '');
  assert.equal(strFromU8(book.export()), source.replace('ne\r\n  Two\r\n\r\nTh', ''));
  book.replaceRange(title, 0, title, 5, '');
  book.replaceRange(book.blocks[1], 0, book.blocks[1], 4, '\n\nSafe 10%');
  const bytes = book.export();
  assert.match(strFromU8(bytes), /Safe 10\\%\r\n\r\n% comment/);
  const reopened = new Manuscript(readTex('reopened.tex', bytes));
  assert.deepEqual(reopened.blocks.map(text), ['', '', '', 'Safe 10\\%', 'Last']);
  const [blankTitle, blankP] = reopened.blocks;
  reopened.replaceRange(blankTitle, 0, blankTitle, 0, 'New');
  reopened.replaceRange(blankP, 0, blankP, 0, 'Restored');
  assert.match(strFromU8(reopened.export()), /^\\title\{New\} % title/);
  assert.deepEqual(readTex('again.tex', reopened.export()).blocks.map(text), [
    'New',
    'Restored',
    '',
    'Safe 10\\%',
    'Last',
  ]);
});
