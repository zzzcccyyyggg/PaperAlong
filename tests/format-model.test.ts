import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Manuscript, targetFor, type Block, type DocumentFile } from '../src/document/model.ts';
import { currentPassage, quotePassage } from '../src/document/passage.ts';
import { Discussions } from '../src/workspace/discussions.ts';
import { WritingDrafts } from '../src/workspace/drafts.ts';
import type { FormatPatch, WordFormat } from '../src/document/format.ts';

function document(...texts: string[]): DocumentFile {
  const blocks: Block[] = texts.map((text, i) => ({
    id: 'source-' + i,
    kind: 'prose',
    guards: [],
    text,
    alignment: 'left',
    word: {
      font: 'Georgia',
      eastAsia: '宋体',
      sizePt: 11,
      lineRule: 'exact',
      linePt: 20,
      firstLinePt: 11,
      runs: [{ start: 0, end: text.length, font: 'Georgia', eastAsia: '宋体', sizePt: 11 }],
    },
  }));
  return {
    name: 'test.docx',
    format: 'docx',
    blocks,
    wordDefault: { word: { sizePt: 12, runs: [] } },
    export: () => new Uint8Array(),
  };
}
const runAt = (b: Block, at: number) => b.word!.runs.find((r) => r.start <= at && at < r.end)!;

test('formatting spans overlap without changing any text anchor or source block', () => {
  const file = document('ab🌿cd', 'efg');
  const source = structuredClone(file.blocks);
  const book = new Manuscript(file);
  const [first, second] = book.blocks;
  const p = { first, start: 1, last: second, end: 2, blocks: book.blocks.slice() };
  const quote = quotePassage(p);
  const local = targetFor(first, 1, 4);
  const drafts = new WritingDrafts();
  const discussions = new Discussions();
  discussions.open(quote).update({ proposal: 'new text' });
  drafts.save({ target: local, value: '草稿', start: 0, end: 1 });
  book.formatRange(first, 1, second, 2, {
    bold: true,
    font: 'Times New Roman',
    line: 1.5,
    alignment: 'center',
    firstLineEm: -1,
    beforePt: 3,
    afterPt: 6,
  });
  assert.equal(book.lastEdit?.formatting, true);
  assert.equal(book.dirty, true);
  assert.equal(book.blocks[0], first);
  assert.ok(currentPassage(book.blocks, p));
  assert.ok(discussions.find(quotePassage(p)));
  assert.equal(drafts.find(targetFor(first, 1, 4))?.value, '草稿');
  assert.equal(first.word?.lineRule, 'auto');
  assert.equal(first.word?.linePt, undefined);
  assert.equal(first.word?.firstLinePt, undefined);
  assert.equal(first.firstLineEm, -1);
  assert.equal(second.alignment, 'center');
  assert.equal(runAt(first, 0).font, 'Georgia');
  assert.equal(runAt(first, 2).eastAsia, 'Times New Roman');
  assert.equal(runAt(second, 2).eastAsia, '宋体');
  book.markSaved();
  const format = first.format;
  book.formatRange(first, 0, first, 4, {
    italic: true,
    bold: false,
    vertical: 'super',
    sizePt: 10.5,
    color: '#AABBCC',
  });
  assert.deepEqual(
    first.format!.runs!.map((r) => [r.start, r.end, r.bold, r.italic]),
    [
      [0, 1, false, true],
      [1, 4, false, true],
      [4, 6, true, undefined],
    ],
  );
  assert.equal(runAt(first, 1).color, '#AABBCC');
  assert.equal(runAt(first, 2).vertical, 'super');
  assert.equal(runAt(first, 1).sizePt, 10.5);
  assert.equal(first.styles?.[0].end, 4);
  assert.equal(book.dirty, true);
  book.undo();
  assert.equal(book.dirty, false);
  assert.equal(first.format, format);
  book.undo();
  assert.equal(first.format, undefined);
  assert.equal(first.word?.lineRule, 'exact');
  assert.equal(second.alignment, 'left');
  assert.equal(book.canUndo, false);
  assert.deepEqual(book.blocks, source);
  book.redo();
  book.redo();
  book.formatRange(first, 0, first, 4, { vertical: 'baseline', font: '仿宋' });
  assert.equal(runAt(first, 0).vertical, undefined);
  assert.equal(runAt(first, 0).eastAsia, '仿宋');
  assert.equal(runAt(first, 0).font, '仿宋');
  book.restore(first);
  assert.equal(first.format, undefined);
  assert.equal(first.word?.font, 'Georgia');
  book.undo();
  assert.equal(runAt(first, 0).font, '仿宋');
  assert.deepEqual(file.blocks, source);
});

test('caret formatting follows typing, repeated letters, deletion, splitting and merging', () => {
  const book = new Manuscript(document('aaaa'));
  const [first] = book.blocks;
  book.formatRange(first, 1, first, 3, { underline: true, italic: true, firstLineEm: 2 });
  const typed = book.replaceRange(first, 2, first, 2, 'a', true, {
    font: '黑体',
    strike: true,
    italic: false,
  }).block;
  assert.deepEqual(
    typed.format!.runs!.map((r) => [r.start, r.end, r.italic]),
    [
      [1, 2, true],
      [2, 3, false],
      [3, 4, true],
    ],
  );
  assert.equal(runAt(typed, 2).underline, true);
  const more = book.replaceRange(typed, 3, typed, 3, 'b', true).block;
  assert.equal(runAt(more, 3).font, '黑体');
  assert.equal(runAt(more, 3).strike, true);
  assert.equal(book.undo(), first);
  assert.equal(book.redo(), more);
  const split = book.replaceRange(more, 2, more, 2, '\n').block;
  assert.equal(split.word?.firstLineEm, 2);
  assert.equal(runAt(split, 0).strike, true);
  assert.equal(runAt(split, 2).italic, true);
  const left = book.blocks[0];
  const joined = book.replaceRange(left, left.text.length, split, 0, '').block;
  assert.deepEqual(joined.format, more.format);
  const deleted = book.replaceRange(joined, 2, joined, 4, '').block;
  assert.deepEqual(deleted.format, first.format);
  assert.equal(runAt(deleted, 2).font, 'Georgia');
  const revised = book.apply(targetFor(deleted, 1, 3), '改写');
  assert.equal(runAt(revised, 2).italic, true);
  assert.equal(runAt(revised, 2).underline, true);
});

test('fields are excluded from run overrides and malformed formatting is rejected atomically', () => {
  const file = document('aXXb', '🌿z');
  file.blocks[0].guards = [{ start: 1, end: 3, label: 'ref', type: 'cite' }];
  const book = new Manuscript(file);
  const [first, last] = book.blocks;
  for (const patch of [
    { color: 'red' },
    { font: 'url(test)' },
    { font: 'a"b' },
    { line: 0 },
    { beforePt: -1 },
    { sizePt: 11.25 },
    { vertical: 'top' },
    { bold: 1 },
    { cellFill: '#AABBCC' },
    { tableBorder: 'grid' },
    { unknown: 'yes' },
  ]) {
    assert.throws(() => book.formatRange(first, 0, last, 3, patch as FormatPatch));
  }
  assert.throws(() => book.formatRange(first, 0, last, 1, { bold: true }));
  for (const format of [
    { runs: [{ start: 0, end: 2, bold: true }] },
    { runs: [{ start: 1, end: 2, bold: true }] },
    {
      runs: [
        { start: 0, end: 1, bold: true },
        { start: 0, end: 1, color: '#012345' },
      ],
    },
    { runs: [{ start: 0, end: 1 }] },
    { runs: [] },
    { alignment: 'outside' },
    { tableWidth: -1 },
    { foo: 1 },
  ])
    assert.throws(() =>
      book.loadFormats([
        { index: 1, format: { alignment: 'center' } },
        { index: 0, format: format as WordFormat },
      ]),
    );
  assert.equal(last.alignment, 'left');
  assert.equal(book.canUndo, false);
  book.formatRange(first, 0, first, 4, { bold: true });
  assert.deepEqual(first.format?.runs, [
    { start: 0, end: 1, bold: true },
    { start: 3, end: 4, bold: true },
  ]);
  const edited = book.replaceRange(first, 1, first, 1, 'a').block;
  assert.equal(edited.guards[0].start, 2);
  assert.deepEqual(edited.format?.runs, [
    { start: 0, end: 2, bold: true },
    { start: 4, end: 5, bold: true },
  ]);
  assert.ok(!runAt(edited, 2).bold);
});

test('new tables resize without moving live cells or deleting text, and restore removes the whole table', () => {
  const book = new Manuscript(document('before', 'after'));
  const [first, last] = book.blocks;
  const table = book.insertTable(first, 2, 2);
  assert.equal(table.word?.sizePt, 12);
  assert.equal(book.blocks.length, 6);
  assert.equal(book.blocks[5], last);
  assert.throws(() => book.insertTable(table, 1, 1));
  assert.throws(() => book.insertTable(first, 0, 3));
  assert.throws(() => book.insertTable(first, 2, 1000));
  const fourth = book.blocks[4];
  const filled = book.replaceRange(fourth, 0, fourth, 0, '写入', false, { bold: true }).block;
  book.formatRange(filled, 0, filled, 0, { cellFill: '#FEEABB', tableBorder: 'three', tableWidth: 85 });
  assert.equal(filled.format?.cellFill, '#FEEABB');
  assert.equal(filled.format?.tableWidth, undefined);
  assert.deepEqual(table.format, { tableBorder: 'three', tableWidth: 85 });
  assert.throws(() => book.resizeTable(filled, 1, 2));
  book.resizeTable(filled, 3, 3);
  assert.equal(book.blocks[5], filled);
  assert.equal(book.blocks[9].cell?.col, 2);
  assert.equal(book.blocks[9].cell?.row, 2);
  book.undo();
  assert.equal(book.blocks[4], filled);
  const paragraph = book.insertAfter(filled, '');
  assert.equal(paragraph.cell, undefined);
  assert.equal(book.blocks[5], paragraph);
  book.restore(filled);
  assert.deepEqual(book.blocks, [first, paragraph, last]);
  book.undo();
  assert.equal(book.blocks[4], filled);
  assert.equal(runAt(filled, 0).bold, true);
  assert.equal(filled.format?.cellFill, '#FEEABB');
  assert.equal(book.blocks[1], table);
  assert.throws(() => book.insertAfter(table, '不可以'));
});

test('reloading extreme table identifiers keeps generated coordinates safe', () => {
  const book = new Manuscript(document('one'));
  book.loadInsertions(
    [-2147483647, -1].map((table, i) => ({ index: i + 1, text: '', cell: { table, row: 0, col: 0 } })),
  );
  assert.equal(book.insertTable(book.blocks[0], 1, 1).cell?.table, -2);
});

test('native table styling always belongs to the first paragraph of a table or cell', () => {
  const file = document('a', 'b', 'c', 'd');
  for (const [i, b] of file.blocks.entries()) {
    b.cell = { table: 1, row: 0, col: i < 2 ? 0 : 1 };
    b.kind = 'cell';
  }
  const book = new Manuscript(file);
  const [a, b, c, d] = book.blocks;
  book.formatRange(b, 0, d, 1, { tableBorder: 'none', cellFill: '#8899AA', alignment: 'center' });
  assert.deepEqual(a.format, { cellFill: '#8899AA', tableBorder: 'none' });
  assert.deepEqual(b.format, { alignment: 'center' });
  assert.deepEqual(c.format, { cellFill: '#8899AA', alignment: 'center' });
  assert.deepEqual(d.format, { alignment: 'center' });
  assert.throws(() => book.resizeTable(a, 3, 4));
  assert.throws(() => book.loadFormats([{ index: 2, format: { tableWidth: 50 } }]));
  assert.throws(() => book.loadFormats([{ index: 1, format: { cellFill: '#FFFFEE' } }]));
  book.undo();
  assert.ok(book.blocks.every((block) => !block.format));
});
