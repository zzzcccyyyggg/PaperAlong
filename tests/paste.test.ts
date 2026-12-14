import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePaste, pasteText } from '../src/ui/paste.ts';

test('normalize Office and Unicode line endings without losing whitespace or empty lines', () => {
  assert.equal(
    normalizePaste('\t甲\r\n\r乙\v丙\f丁\u0085戊\u2028己\u2029\n  庚\t'),
    '  甲\n\n乙\n丙\n丁\n戊\n己\n\n  庚  ',
  );
  assert.equal(normalizePaste('\n\n'), '\n\n');
  assert.equal(normalizePaste('陈述\u0007\u0000\r\n\u001f结果\ufffc'), '陈述\n结果');
  assert.equal(normalizePaste('\ufffc\u0000'), '');
});

test('leave manuscript punctuation, emoji and protected placeholders available for validation', () => {
  const text = '  Café e\u0301 👩‍🔬　α ≤ 2.5% ⟦1⟧\n⟦2⟧  ';
  assert.equal(normalizePaste(text), text);
  assert.equal(pasteText(null, '甲\t乙\r\n丙'), '甲  乙\n丙');
  assert.equal(pasteText(null), '');
});
