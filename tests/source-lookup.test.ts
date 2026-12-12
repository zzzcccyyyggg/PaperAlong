import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyCandidate, targetFor, type Block } from '../src/document/model.ts';
import { readTex } from '../src/document/tex.ts';
import { readReference } from '../src/workspace/references.ts';
import { citationMarkers, citationParts, citationPreview } from '../src/workspace/citations.ts';

const tex = (text: string) => readTex('test.tex', new TextEncoder().encode(text)).blocks[0];

test('citation markers use raw UTF-16 offsets, ignore guards and require a saved number', () => {
  const b = tex('🌳[5] $a[5]$ \\cite[5]{x} [6][5][42] [05] [0] % [5]');
  const numbers = new Set([5, 42]);
  assert.deepEqual(citationMarkers(b, new Set()), []);
  assert.deepEqual(citationMarkers(b, numbers), [
    { start: 2, end: 5, number: 5 },
    { start: b.text.indexOf('[5][42]'), end: b.text.indexOf('[42]'), number: 5 },
    { start: b.text.indexOf('[42]'), end: b.text.indexOf('[42]') + 4, number: 42 },
  ]);
  const partial: Block = {
    id: 'word',
    kind: 'prose',
    text: '[5][5]',
    guards: [{ type: 'revision', start: 1, end: 3, label: '[5]' }],
  };
  assert.deepEqual(citationMarkers(partial, numbers), [{ start: 3, end: 6, number: 5 }]);
});

test('source lookup is confined to one bibliography record, including a long split abstract', async () => {
  const long = '森林'.repeat(1700);
  for (const [name, records] of [
    [
      'sample.bib',
      '@article{x,title={Other}}\n@book{y,title={林地},abstract={' + long + '}}\n@book{z,title={Other}}',
    ],
    [
      'sample.ris',
      'TY  - BOOK\nTI  - Other\nER  -\nTY  - BOOK\nTI  - 林地\nAB  - ' +
        long +
        '\nER  -\nTY  - BOOK\nTI  - Other',
    ],
  ]) {
    const source = await readReference(new File([records], name));
    assert.ok(source.parts.length >= 5);
    assert.deepEqual(citationParts(source, 1), source.parts.slice(1, -1));
    assert.deepEqual(citationParts(source, 2), source.parts.slice(1, -1));
    assert.deepEqual(citationParts(source, source.parts.length - 1), source.parts.slice(-1));
    assert.deepEqual(citationParts(source, 0), source.parts.slice(0, 1));
  }
  const notes = await readReference(new File(['第一段\n\n第二段'], 'notes.txt'));
  assert.deepEqual(citationParts(notes, 0), notes.parts);
  assert.deepEqual(citationParts({ ...notes, manual: true }, 0), []);
});

test('citation preview preserves punctuation and formulas, rejects duplicate and partial markers', () => {
  const original = tex('试验 $x^2$ 有效。');
  const target = targetFor(original);
  const first = citationPreview(target, 5);
  assert.equal(first.reason, undefined);
  assert.equal(first.candidate, '试验 ⟦1⟧ 有效[5]。');
  const updated = applyCandidate(original, target, first.candidate!);
  assert.equal(updated.text, '试验 $x^2$ 有效[5]。');
  assert.match(citationPreview(targetFor(updated), 5).reason!, /已有/);
  const end = updated.text.indexOf('[5]');
  assert.match(citationPreview(targetFor(updated, 0, end), 5).reason!, /已有/);
  assert.match(citationPreview(targetFor(updated, 0, end + 2), 6).reason!, /编号中间/);
  assert.match(citationPreview(targetFor(tex('说明[5][6]。')), 5).reason!, /已有/);
  assert.equal(
    citationPreview(targetFor(tex('说明[5]。新段落。')), 5).candidate,
    '说明[5]。新段落[5]。',
  );
  assert.equal(citationPreview(targetFor({ ...original, readonly: '本段只读' }), 7).reason, '本段只读');
  assert.match(citationPreview(undefined, 7).reason!, /先选中/);
});

test('a numeric citation after a TeX command remains ordinary text after reopening', () => {
  const target = targetFor(tex('见 \\cite{book}。'));
  const { candidate } = citationPreview(target, 12);
  const revised = applyCandidate(target.block, target, candidate!);
  const reopened = tex(revised.text);
  assert.deepEqual(
    reopened.guards.map((guard) => guard.label),
    ['\\cite{book}'],
  );
  assert.deepEqual(
    citationMarkers(reopened, new Set([12])).map((m) => m.number),
    [12],
  );
});
