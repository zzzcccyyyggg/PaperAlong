import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { openHeadlessDocument, TreeDocumentStore, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { createWord, readWord } from '../src/document/word.ts';
import { Manuscript, targetFor, type Block } from '../src/document/model.ts';
import type { WordFormat } from '../src/document/format.ts';

const xml = (data: Uint8Array) => strFromU8(unzipSync(data)['word/document.xml']);
const text = (b: Block) => b.text;
const apply = (block: Block, format: WordFormat) => ({ ...block, format });
const at = (b: Block, n: number) => b.word!.runs.find((r) => r.start <= n && n < r.end)!;
const font = {
  font: '楷体',
  sizePt: 13.5,
  color: '#B22D48',
  bold: true,
  italic: true,
  underline: true,
  strike: true,
  vertical: 'super',
} as const;

test('format-only export preserves adjacent text, other properties and the original package', async () => {
  const source = await createWord('sample.docx', ['标题', 'one🌱two']);
  const files = unzipSync(source.export(source.blocks, false));
  files['word/document.xml'] = strToU8(
    strFromU8(files['word/document.xml']).replace(
      '<w:r><w:t>one',
      '<w:pPr><w:spacing w:line="400" w:lineRule="exact" w:after="100"/><w:ind w:left="200" w:hanging="240"/></w:pPr>' +
        '<w:r><w:rPr><w:rFonts w:asciiTheme="majorHAnsi"/><w:color w:val="004455"/></w:rPr><w:t>one',
    ),
  );
  const bytes = zipSync(files, { level: 0 });
  const file = readWord('sample.docx', bytes);
  const [title, body] = file.blocks;
  const altered = apply(body, {
    runs: [{ start: 3, end: 5, ...font }],
    alignment: 'justify',
    line: 1.5,
    beforePt: 12,
    firstLineEm: 2,
  });
  for (const tracked of [false, true]) {
    const result = file.export([title, altered], tracked);
    const [first, saved] = readWord('saved.docx', result).blocks;
    assert.deepEqual(first.word, title.word);
    assert.equal(saved.text, body.text);
    for (const i of [0, 5]) assert.equal(at(saved, i).color, '#004455');
    for (const [key, value] of Object.entries(font))
      assert.equal(at(saved, 3)[key as keyof typeof font], value, key);
    assert.equal(at(saved, 3).eastAsia, font.font);
    assert.equal(saved.alignment, 'justify');
    assert.equal(saved.word!.line, 1.5);
    assert.equal(saved.word!.beforePt, 12);
    assert.equal(saved.word!.afterPt, 5);
    assert.equal(saved.word!.leftPt, 10);
    assert.equal(saved.word!.firstLineEm, 2);
    assert.doesNotMatch(xml(result), /<w:(?:ins|del) /);
  }
  assert.equal(file.export(file.blocks, false), bytes);
});

test('explicit formatting follows visible text across tracked changes and leaves deleted runs intact', async () => {
  const file = await createWord('sample.docx', ['Title', 'before abc after']);
  const book = new Manuscript(file);
  const current = book.apply(targetFor(book.blocks[1], 7, 10), 'renewed');
  const blocks = [
    book.blocks[0],
    apply(current, {
      runs: [
        { start: 5, end: 16, ...font },
        { start: 16, end: 17, bold: false, underline: false, vertical: 'baseline' },
      ],
      firstLineEm: -1.5,
    }),
  ];
  for (const tracked of [false, true]) {
    const result = file.export(blocks, tracked);
    const saved = readWord('review.docx', result).blocks[1];
    assert.equal(saved.word!.firstLineEm, -1.5);
    for (let n = 0; n < saved.text.length; n++)
      assert.equal(at(saved, n).bold, n >= 5 && n < 16, 'offset ' + n);
    if (!tracked) continue;
    assert.match(xml(result), /<w:delText[^>]*>abc/);
    const opened = openHeadlessDocument(result);
    assert.ok(opened.ok);
    const store = new TreeDocumentStore(opened.view.currentPackage());
    assert.ok(
      store.transact((ctx) => {
        ctx.apply({ op: 'rejectAllRevisions' });
      }).ok,
    );
    const original = readWord('rejected.docx', writeOoxmlPackage(store.package)).blocks[1];
    assert.equal(original.text, file.blocks[1].text);
    assert.equal(at(original, 7).bold, false);
  }
});

function table(id: number, cells: string[][]) {
  return cells.flatMap((row, r) =>
    row.map(
      (text, c): Block => ({
        id: [id, r, c].join('/'),
        text,
        kind: 'cell',
        guards: [],
        cell: { table: id, row: r, col: c },
      }),
    ),
  );
}

test('new and existing Word tables take width, borders and per-cell formatting without merging', async () => {
  const file = await createWord('sample.docx', ['Title', 'Lead', 'Next']);
  const book = new Manuscript(file);
  const insert = book.insertAfter(book.blocks[1], 'Extra');
  const cells = table(-1, [
    ['A & B', '<名>'],
    ['', '2'],
    ['3', '4'],
  ]);
  cells[0] = apply(cells[0], {
    tableBorder: 'three',
    tableWidth: 75,
    cellFill: '#DAEBFC',
    runs: [{ start: 0, end: 1, ...font }],
  });
  cells[1] = apply(cells[1], { alignment: 'center', line: 1.5 });
  const adjacent = table(-2, [['other']]);
  const tail = table(-3, [['last', 'cell']]);
  const blocks = [
    book.blocks[0],
    book.blocks[1],
    apply(insert, { runs: [{ start: 0, end: 5, bold: true }] }),
    ...cells,
    ...adjacent,
    book.blocks[3],
    ...tail,
  ];
  for (const tracked of [false, true]) {
    const result = file.export(blocks, tracked);
    const saved = readWord('tables.docx', result);
    assert.deepEqual(saved.blocks.map(text), blocks.map(text));
    assert.equal(saved.wordLayout!.tables.size, 3);
    assert.equal(at(saved.blocks[2], 0).bold, true);
    assert.equal(at(saved.blocks[3], 0).font, font.font);
    assert.equal(saved.blocks[4].alignment, 'center');
    const first = saved.wordLayout!.tables.get(1)!;
    assert.equal(first.style.width, '75%');
    assert.equal(first.cells[0][0].style.backgroundColor, '#DAEBFC');
    assert.match(String(first.cells[0][0].style.borderBottom), /solid/);
    assert.equal(first.cells[1][1].style.borderBottom, 'none');
    assert.equal(first.cells[1][1].style.borderRight, 'none');
    assert.match(String(first.cells[2][1].style.borderBottom), /solid/);
    assert.match(String(saved.wordLayout!.tables.get(2)!.cells[0][0].style.borderTop), /solid/);
    const edited = saved.blocks.slice();
    edited[3] = apply(edited[3], { tableBorder: 'none', tableWidth: 90 });
    edited[5] = apply(edited[5], { cellFill: '#FFFEDD' });
    const resaved = readWord('restyled.docx', saved.export(edited, tracked));
    const firstAgain = resaved.wordLayout!.tables.get(1)!;
    assert.equal(firstAgain.style.width, '90%');
    assert.equal(firstAgain.cells[0][0].style.borderTop, 'none');
    assert.equal(firstAgain.cells[0][0].style.backgroundColor, '#DAEBFC');
    assert.equal(firstAgain.cells[1][0].style.backgroundColor, '#FFFEDD');
    assert.deepEqual(saved.wordLayout!.tables.get(2), resaved.wordLayout!.tables.get(2));
  }
});

test('editing around a Word field preserves the field and cannot format its interior', () => {
  const bytes = readFileSync('public/canopy.docx');
  const file = readWord('sample.docx', bytes);
  const blocks = file.blocks.slice();
  const i = blocks.findIndex((b) => b.guards.some((g) => g.type === 'cite'));
  const p = blocks[i],
    g = p.guards[0];
  assert.ok(g.start && g.end < p.text.length);
  blocks[i] = apply(p, {
    runs: [
      { start: 0, end: g.start, bold: true },
      { start: g.end, end: p.text.length, italic: true },
    ],
  });
  const saved = readWord('saved.docx', file.export(blocks, false)).blocks[i];
  assert.deepEqual(saved.guards, p.guards);
  assert.equal(at(saved, 0).bold, true);
  assert.equal(at(saved, g.end).italic, true);
  blocks[i] = apply(p, { runs: [{ start: 0, end: p.text.length, bold: true }] });
  assert.throws(() => file.export(blocks, false), /保护/);
});

test('a table after a tracked paragraph join leaves the deleted text attached to the correct revision', async () => {
  const file = await createWord('study.docx', ['Study', 'First', 'Second', 'Third']);
  const book = new Manuscript(file);
  const merged = book.replaceRange(book.blocks[1], 3, book.blocks[2], 2, '').block;
  book.formatRange(merged, 0, merged, 3, { bold: true });
  const cell = book.insertTable(merged, 1, 1);
  const filled = book.replaceRange(cell, 0, cell, 0, '<text> & value').block;
  book.formatRange(filled, 1, filled, 5, {
    font: 'Arial',
    sizePt: 16,
    cellFill: '#FBFBFB',
    tableWidth: 60,
  });
  const after = book.insertAfter(filled, 'Following');
  book.formatRange(after, 0, after, after.text.length, { italic: true });
  for (const tracked of [false, true]) {
    const result = book.export(tracked);
    const saved = readWord('result.docx', result);
    assert.deepEqual(saved.blocks.map(text), book.blocks.map(text));
    assert.equal(at(saved.blocks[1], 0).bold, true);
    assert.equal(at(saved.blocks[2], 2).sizePt, 16);
    assert.equal(at(saved.blocks[3], 1).italic, true);
    assert.equal(saved.wordLayout!.tables.get(1)!.style.width, '60%');
    if (!tracked) continue;
    for (const op of ['rejectAllRevisions', 'acceptAllRevisions'] as const) {
      const opened = openHeadlessDocument(result);
      assert.ok(opened.ok);
      const store = new TreeDocumentStore(opened.view.currentPackage());
      assert.ok(
        store.transact((ctx) => {
          ctx.apply({ op });
        }).ok,
      );
      const reviewed = readWord('reviewed.docx', writeOoxmlPackage(store.package));
      const expected =
        op === 'rejectAllRevisions'
          ? ['Study', 'First', 'Second', '<text> & value', 'Third']
          : book.blocks.map(text);
      assert.deepEqual(reviewed.blocks.map(text), expected);
    }
  }
});
