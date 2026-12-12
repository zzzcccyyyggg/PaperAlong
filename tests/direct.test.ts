import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Manuscript, targetFor, translate } from '../src/document/model.ts';
import { readTex } from '../src/document/tex.ts';

test('direct edits use exact offsets with repeated words, whitespace and supplementary characters', () => {
  for (const [before, start, end, replacement, after] of [
    ['街道热环境', 2, 2, '夏季', '街道夏季热环境'],
    ['🌱树冠', 0, 2, '🌿', '🌿树冠'],
    ['x🟧', 1, 3, '', 'x'],
    ['此处', 0, 0, '🌱', '🌱此处'],
    ['📚论文', 0, 2, '', '论文'],
    ['研究 研究', 0, 3, '', '研究'],
    ['方法', 1, 1, ' ', '方 法'],
    ['🙂', 0, 2, '🌡️', '🌡️'],
    ['🟫a', 0, 2, '🟩', '🟩a'],
    ['1 2', 2, 2, ' ', '1  2'],
    ['指标对照', 0, 4, '实地走访', '实地走访'],
  ] as const) {
    const book = new Manuscript(readTex('input.tex', new TextEncoder().encode(before)));
    const [block] = book.blocks;
    const caret = book.replaceRange(block, start, block, end, replacement);
    assert.equal(caret.block.text, after);
    assert.equal(caret.offset, start + replacement.length);
    assert.equal(book.undo(), block);
  }
});

test('a note on a surviving phrase follows the actual caret position', () => {
  const book = new Manuscript(readTex('input.tex', new TextEncoder().encode('测量街道温度。')));
  const [block] = book.blocks;
  const anchor = targetFor(block, 2, 4);
  const caret = book.replaceRange(block, 0, block, 0, '分组');
  assert.deepEqual(translate(anchor, book.lastEdit!), targetFor(caret.block, 4, 6));
});
