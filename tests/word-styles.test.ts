import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { openHeadlessDocument, TreeDocumentStore, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { Manuscript, targetFor, type Block } from '../src/document/model.ts';
import { readWord } from '../src/document/word.ts';
import { openSession, saveSession } from '../src/workspace/session.ts';
import { Discussions } from '../src/workspace/discussions.ts';

function sample() {
  const files = unzipSync(readFileSync(new URL('../public/canopy.docx', import.meta.url)));
  const run = (text: string, properties = '') =>
    '<w:r><w:rPr>' + properties + '</w:rPr><w:t>' + text + '</w:t></w:r>';
  const body =
    '<w:p><w:pPr><w:jc w:val="center"/><w:ind w:firstLineChars="200"/></w:pPr>' +
    run('🌿温度') +
    run('显', '<w:rStyle w:val="Emphasis"/><w:b/>') +
    run('著', '<w:b/><w:i/>') +
    run('下降', '<w:u w:val="single"/><w:strike/>') +
    run('。', '<w:rStyle w:val="Emphasis"/><w:i w:val="0"/>') +
    '</w:p><w:p><w:pPr><w:jc w:val="both"/><w:ind w:hanging="220"/></w:pPr>' +
    run('A', '<w:vertAlign w:val="superscript"/>') +
    run('x', '<w:vertAlign w:val="subscript"/>') +
    '<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>' +
    run('趋势', '<w:b/>') +
    run('。') +
    '</w:p>';
  files['word/document.xml'] = strToU8(
    strFromU8(files['word/document.xml']).replace(
      /<w:body>.*<w:sectPr/s,
      '<w:body>' + body + '<w:sectPr',
    ),
  );
  return new Manuscript(readWord('runs.docx', zipSync(files, { level: 0 })));
}

function marks(block: Block) {
  return block.styles?.map(({ start, end, ...style }) => ({
    text: block.text.slice(start, end),
    ...style,
  }));
}

test('Word reflow resolves named and direct formatting without adding offsets to the text', () => {
  const book = sample();
  const [a, b] = book.blocks;
  assert.equal(a.alignment, 'center');
  assert.equal(a.firstLineEm, 2);
  assert.deepEqual(a.styles, [
    { start: 4, end: 6, bold: true, italic: true },
    { start: 6, end: 8, underline: true, strike: true },
  ]);
  assert.equal(targetFor(a, 4, 8).original, '显著下降');
  assert.equal(b.alignment, 'justify');
  assert.equal(b.firstLineEm, -1);
  assert.equal(targetFor(b).original, 'Ax⟦1⟧趋势。');
  assert.deepEqual(marks(b), [
    { text: 'A', vertical: 'super' },
    { text: 'x', vertical: 'sub' },
    { text: '趋势', bold: true },
  ]);
});

test('replacing a full run keeps its own formatting in the workspace and both DOCX export modes', async () => {
  const book = sample();
  const [a, b] = book.blocks;
  const after = book.apply(targetFor(a, 4, 6), '持续性');
  assert.deepEqual(marks(after), [
    { text: '持续性', bold: true, italic: true },
    { text: '下降', underline: true, strike: true },
  ]);
  book.undo();
  assert.equal(book.blocks[0], a);
  book.redo();
  book.apply(targetFor(book.blocks[0]), '🌿夜间温度持续性下降。');
  const next = book.apply(targetFor(b), 'Ax⟦1⟧指标值。');
  assert.deepEqual(marks(next)?.at(-1), { text: '指标值', bold: true });
  const workspace = saveSession({ book, notes: [], discussions: new Discussions() });
  const reopened = await openSession('sample.paperalong', workspace);
  const styles = (blocks: Block[]) => blocks.map((b) => b.styles);
  assert.deepEqual(styles(reopened.book.blocks), styles(book.blocks));
  for (const tracked of [false, true]) {
    const bytes = reopened.book.export(tracked);
    const xml = strFromU8(unzipSync(bytes)['word/document.xml']);
    assert.equal(xml.includes('<w:delText'), tracked);
    assert.match(xml, /<m:oMath>/);
    const saved = readWord('result.docx', bytes);
    assert.deepEqual(styles(saved.blocks), styles(book.blocks));
    assert.equal(saved.blocks[0].alignment, 'center');
    assert.equal(saved.blocks[1].firstLineEm, -1);
    if (!tracked) continue;
    const opened = openHeadlessDocument(bytes);
    assert.ok(opened.ok);
    for (const op of ['rejectAllRevisions', 'acceptAllRevisions'] as const) {
      const store = new TreeDocumentStore(opened.view.currentPackage());
      assert.ok(
        store.transact((ctx) => {
          ctx.apply({ op });
        }).ok,
      );
      const resolved = readWord('reviewed.docx', writeOoxmlPackage(store.package));
      const expected = op === 'rejectAllRevisions' ? book.file.blocks : book.blocks;
      assert.deepEqual(
        resolved.blocks.map((b) => targetFor(b).original),
        expected.map((b) => targetFor(b).original),
      );
      assert.deepEqual(styles(resolved.blocks), styles(expected));
    }
  }
});
