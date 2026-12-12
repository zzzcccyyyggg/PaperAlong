import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canType, changedRange } from '../src/document/direct.ts';
import { type Block, applyCandidate, targetFor, translate } from '../src/document/model.ts';

const base: Block = { id: 'a', kind: 'prose', text: '测量街道温度。', guards: [] };
test('direct typing skips protected fields and malformed or empty text', () => {
  assert.ok(canType(base));
  assert.ok(!canType({ ...base, readonly: '保护' }));
  assert.ok(!canType({ ...base, text: '' }));
  assert.ok(!canType({ ...base, guards: [{ type: 'object', start: 0, end: 1, label: '图片' }] }));
});
test('direct edits preserve offsets, supplementary characters and unaffected questions', () => {
  for (const [before, after] of [
    ['街道热环境', '街道夏季热环境'],
    ['🌱树冠', '🌿树冠'],
    ['x🟧', 'x'],
    ['此处', '🌱此处'],
    ['📚论文', '论文'],
    ['研究 研究', '研究'],
    ['方法', '方 法'],
    ['🙂', '🌡️'],
    ['🟫a', '🟩a'],
    ['1 2', '1  2'],
    ['指标对照', '实地走访'],
  ]) {
    const block = { ...base, text: before };
    const { target, replacement } = changedRange(block, after);
    assert.equal(applyCandidate(block, target, replacement).text, after);
    assert.doesNotMatch(target.original, /[\ud800-\udfff]/u);
  }
  const { target, replacement } = changedRange(base, '分组测量街道温度。');
  const block = applyCandidate(base, target, replacement);
  const moved = translate(targetFor(base, 2, 4), {
    before: target,
    after: targetFor(block, target.start, target.start + replacement.length),
  });
  assert.deepEqual(moved, targetFor(block, 4, 6));
});
