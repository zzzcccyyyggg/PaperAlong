import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  MAX_FILE,
  Manuscript,
  checkCandidate,
  displayText,
  openable,
  targetFor,
} from '../src/document/model.ts';
import { combinePieces, suggestionPieces } from '../src/document/suggestions.ts';
import { readTex } from '../src/document/tex.ts';
import { readWord } from '../src/document/word.ts';

const demo = new Uint8Array(readFileSync(new URL('../public/canopy.docx', import.meta.url)));
const word = (bytes: Uint8Array = demo) => new Manuscript(readWord('draft.docx', bytes));
const tex = (text: string) => new Manuscript(readTex('draft.tex', strToU8(text)));

test('rejects empty, oversized, encrypted or unrelated input', () => {
  assert.throws(() => openable('draft.docx', MAX_FILE + 1));
  assert.throws(() => openable('draft.doc', 5));
  assert.throws(() => openable('draft.tex', 0));
  assert.throws(() => readWord('invalid.docx', strToU8('invalid')));
  assert.throws(() => readTex('bytes.tex', new Uint8Array([0xff, 0xfd])));
});

test('partial selections are anchored to a specific occurrence and version', () => {
  const book = tex('重复句，重复句。\n重复句，重复句。');
  const selection = targetFor(book.blocks[1], 4, 7);
  assert.equal(selection.original, '重复句');
  book.apply(selection, '最后一句');
  assert.equal(strFromU8(book.export()), '重复句，重复句。\n重复句，最后一句。');
  assert.throws(() => book.apply(selection, '过期建议'), /已.*变化/);
  assert.equal(book.dirty, true);
  book.markSaved();
  assert.equal(book.dirty, false);
  book.undo();
  assert.equal(book.dirty, true);
  assert.equal(book.blocks[1].text, '重复句，重复句。');
  book.redo();
  assert.equal(book.dirty, false);
  book.undo();
  book.apply(selection, '再修改');
  assert.equal(book.canRedo, false);
});

test('TeX preserves BOM, CRLF, preamble, comments, environments, commands and in-line math', () => {
  const input =
    '\uFEFF\\documentclass{article}\r\n\\title{Study}\r\n\\begin{document}\r\n\\section{Results}\r\n  Conclusion $x_i$ see \\cite{alpha,beta}. % secret\r\n\\begin{align}\r\n  x=y\r\n\\end{align}\r\n\\end{document}\r\n';
  const book = tex(input);
  assert.deepEqual(
    book.blocks.map((b) => b.kind),
    ['title', 'heading', 'prose'],
  );
  assert.equal(new TextDecoder('utf-8', { ignoreBOM: true }).decode(book.export()), input);
  const selected = targetFor(book.blocks[2]);
  assert.equal(selected.original, 'Conclusion ⟦1⟧ see ⟦2⟧. ⟦3⟧');
  assert.equal(targetFor(book.blocks[2], 14, 15).original, '⟦1⟧');
  for (const invalid of [
    'No fields',
    '⟦1⟧ ⟦1⟧ ⟦3⟧',
    '⟦2⟧ ⟦1⟧ ⟦3⟧',
    selected.original + '\n',
    selected.original + 'hidden',
    '\\input{new} ' + selected.original,
  ]) {
    assert.ok(checkCandidate(selected, invalid));
    assert.throws(() => book.apply(selected, invalid));
  }
  book.apply(selected, 'Result ⟦1⟧ see ⟦2⟧. ⟦3⟧');
  const newer = book.blocks[2];
  assert.equal(newer.guards[0].start, 7);
  assert.equal(displayText(targetFor(newer)), newer.text);
  book.apply(targetFor(newer, 0, 6), 'Results');
  assert.deepEqual(book.export(), strToU8(input.replace('Conclusion', 'Results')));
});

test('selecting individual changes cannot drop or relocate formulas', () => {
  const book = tex('第一句 $x$ 第二句。');
  const t = targetFor(book.blocks[0]);
  const proposal = '新句 ⟦1⟧ 第三句。';
  const pieces = suggestionPieces(t, proposal);
  const all = new Set(pieces.flatMap((p) => (p.change == null ? [] : [p.change])));
  assert.equal(combinePieces(pieces, new Set()), proposal);
  assert.equal(combinePieces(pieces, all), t.original);
  assert.deepEqual(suggestionPieces(t, '改坏标记'), []);
  const mix = combinePieces(pieces, new Set([0]));
  assert.equal(mix, '第一句 ⟦1⟧ 第三句。');
  book.apply(t, mix);
  assert.equal(strFromU8(book.export()), '第一句 $x$ 第三句。');
});

test('unedited DOCX remains byte-identical, including after undo', () => {
  const book = word();
  assert.equal(book.export(true), demo);
  book.apply(targetFor(book.blocks[4]), '只修改这一句。');
  book.undo();
  assert.equal(book.export(), demo);
});

test('native DOCX revisions are reversible across paragraphs, fields and table cells', () => {
  const book = word();
  book.apply(targetFor(book.blocks[4]), '树冠覆盖率较高的街道上，行人报告的热舒适度更高。');
  const paragraph = book.blocks.find((b) => b.text.includes('见表'))!;
  const selection = targetFor(paragraph);
  assert.equal(selection.guards[0].label, '1');
  assert.throws(() => book.apply(selection, selection.original.replace('⟦1⟧', '1')));
  book.apply(selection, '各组数据见表 ⟦1⟧。午后两组评分相差 1.6 分。');
  const cell = book.blocks.find((b) => b.cell && b.text === '低于 20%')!;
  book.apply(targetFor(cell), '不足 20%');
  for (const tracked of [true, false]) {
    const data = book.export(tracked);
    const files = unzipSync(data);
    const xml = strFromU8(files['word/document.xml']);
    assert.equal(xml.includes('<w:ins '), tracked);
    assert.equal(xml.includes('<w:delText'), tracked);
    assert.equal(xml.includes('w:author="PaperAlong"'), tracked);
    assert.match(xml, /REF CanopyTable/);
    assert.match(xml, /SEQ Table/);
    assert.match(xml, /bookmarkStart/);
    assert.match(strFromU8(files['word/header1.xml']), /模拟稿/);
    assert.match(strFromU8(files['word/footer1.xml']), /PAGE/);
    const reopened = word(data);
    assert.deepEqual(
      reopened.blocks.map((b) => b.text),
      book.blocks.map((b) => b.text),
    );
    assert.equal(!!reopened.blocks[4].readonly, tracked);
    if (tracked) assert.throws(() => reopened.apply(targetFor(reopened.blocks[4]), '覆盖原修订'));
  }
});

test('existing revision, comment anchors, OMML and a citation field survive an adjacent edit', () => {
  const entries = unzipSync(demo);
  const extra =
    '<w:p><w:r><w:t>试验表明</w:t></w:r>' +
    '<m:oMath><m:f><m:num><m:r><m:t>x</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>' +
    '<w:r><w:t>见</w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText> ADDIN ZOTERO_ITEM CSL_CITATION {"key":"mock"} </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>[2]</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>' +
    '<w:commentRangeStart w:id="7"/><w:r><w:t>待核对</w:t></w:r><w:commentRangeEnd w:id="7"/><w:r><w:commentReference w:id="7"/></w:r></w:p>' +
    '<w:p><w:del w:id="20" w:author="Test"><w:r><w:delText>旧文</w:delText></w:r></w:del><w:ins w:id="21" w:author="Test"><w:r><w:t>新文</w:t></w:r></w:ins></w:p>';
  entries['word/document.xml'] = strToU8(
    strFromU8(entries['word/document.xml']).replace('<w:sectPr', extra + '<w:sectPr'),
  );
  const book = word(new Uint8Array(zipSync(entries)));
  const t = targetFor(book.blocks.at(-2)!);
  assert.deepEqual(
    t.guards.map((g) => g.type),
    ['math', 'cite', 'comment'],
  );
  assert.equal(t.guards[0].formula, '\\frac{x}{2}');
  assert.equal(t.original, '试验表明⟦1⟧见⟦2⟧⟦3⟧');
  assert.equal(book.blocks.at(-1)?.text, '新文');
  assert.ok(book.blocks.at(-1)?.readonly);
  book.apply(t, '实验结果表明⟦1⟧见⟦2⟧⟦3⟧');
  for (const tracked of [false, true]) {
    const compiled = book.export(tracked);
    const xml = strFromU8(unzipSync(compiled)['word/document.xml']);
    for (const snippet of [
      '<m:oMath>',
      '<w:commentRangeStart',
      'ADDIN ZOTERO_ITEM',
      '<w:commentReference',
      'w:author="Test"',
    ])
      assert.ok(xml.includes(snippet), snippet);
    assert.equal(word(compiled).blocks.at(-1)?.text, '新文');
  }
});
