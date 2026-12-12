import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocument } from '../src/document/create.ts';
import { targetFor, type Block } from '../src/document/model.ts';
import { compact, projectSummary } from '../src/workspace/projects.ts';
import { openSession, saveSession } from '../src/workspace/session.ts';

const manifest = (bytes: Uint8Array) => JSON.parse(strFromU8(unzipSync(bytes)['workspace.json']));
const contents = ({ kind, text, cell, format }: Block) => ({ kind, text, cell, format });

async function draft() {
  const file = await createDocument('研究', 'docx', '研究结果表明。');
  return openSession(file.name, file.export(file.blocks, false));
}

async function rejectChanges(bytes: Uint8Array, patches: object[]) {
  const files = unzipSync(bytes);
  const data = manifest(bytes);
  for (const patch of patches) {
    const changed = { ...files, 'workspace.json': strToU8(JSON.stringify({ ...data, ...patch })) };
    await assert.rejects(openSession('invalid.paperalong', zipSync(changed, { level: 0 })), /工作稿/);
  }
}

test('format-only edits stay separate from the original Word file and require v4', async () => {
  const session = await draft();
  const { book } = session;
  const original = saveSession(session);
  assert.equal(manifest(original).version, 2);
  const body = book.blocks[1];
  book.formatRange(body, 1, body, 5, { bold: true, sizePt: 16, alignment: 'center' });
  const saved = saveSession(session);
  const data = manifest(saved);
  assert.equal(data.version, 4);
  assert.equal(data.insertions, undefined);
  assert.ok(book.blocks[1].format?.runs?.length);
  assert.deepEqual(data.edits, [{ index: 1, format: book.blocks[1].format }]);
  assert.deepEqual(unzipSync(saved)['source.docx'], unzipSync(original)['source.docx']);
  const copy = await openSession('手机.paperalong', saved);
  assert.deepEqual(copy.book.blocks.map(contents), book.blocks.map(contents));
  assert.deepEqual(copy.book.blocks[1].word, book.blocks[1].word);
  assert.equal(copy.book.blocks[1].alignment, 'center');
  assert.equal(copy.book.dirty, false);
  assert.equal(copy.book.canUndo, false);
  book.undo();
  assert.deepEqual(manifest(saveSession(session)), manifest(original));
  book.apply(targetFor(body), '只有文字改动。');
  assert.equal(manifest(saveSession(session)).version, 2);
});

test('a compact cloud save restores tables, final text offsets and live anchors together', async () => {
  const session = await openSession('绿荫.docx', new Uint8Array(readFileSync('public/canopy.docx')));
  const { book, discussions } = session;
  const previous = saveSession(session);
  const [first, second, third] = book.blocks.slice(3, 6);
  book.replaceRange(first, first.text.length, second, 0, '');
  const appended = book.replaceRange(third, third.text.length, third, third.text.length, '进一步分析。');
  book.formatRange(appended.block, third.text.length, appended.block, appended.offset, { italic: true });
  const caption = book.insertAfter(book.blocks[3], '表格标题');
  book.formatRange(caption, 0, caption, 4, { underline: true });
  const head = book.insertTable(book.get(caption.id), 2, 2);
  const index = book.blocks.indexOf(head);
  const filled = book.replaceRange(head, 0, head, 0, '时段').block;
  book.formatRange(filled, 0, filled, 2, {
    bold: true,
    cellFill: '#FEEABB',
    tableBorder: 'three',
    tableWidth: 75,
  });
  const originalCell = book.blocks.find((b) => b.cell && b.cell.table >= 0)!;
  book.formatRange(originalCell, 0, originalCell, 1, { cellFill: '#CCDDEE' });
  const cell = book.blocks[index];
  const target = targetFor(cell);
  session.selection = target;
  session.notes.push({ id: cell.id, quote: target.original, body: '填写采样时段', target });
  discussions.open(target).update({ input: '按小时划分？' });

  const next = saveSession(session);
  const data = manifest(next);
  assert.ok(data.edits.some((edit: { tableCells?: number }) => edit.tableCells === 4));
  assert.deepEqual(
    data.insertions.slice(1),
    book.blocks.slice(index, index + 4).map(({ text, cell }, i) => ({ index: index + i, text, cell })),
  );
  assert.deepEqual(data.insertions[0], { index: index - 1, text: caption.text });
  const { body, copy } = compact(previous, next);
  assert.ok(copy);
  const [from, size, to] = copy.split(',').map(Number);
  const restored = new Uint8Array(body.length + size);
  restored.set(body.subarray(0, to));
  restored.set(previous.subarray(from, from + size), to);
  restored.set(body.subarray(to), to + size);
  assert.deepEqual(restored, next);

  const reopened = await openSession('云端.paperalong', restored);
  const selected = reopened.book.blocks[index];
  assert.deepEqual(reopened.book.blocks.map(contents), book.blocks.map(contents));
  assert.equal(reopened.selection?.block, selected);
  assert.equal(reopened.notes[0].target.block, selected);
  assert.equal(reopened.discussions.find(targetFor(selected))?.data.input, '按小时划分？');
  assert.deepEqual(projectSummary(reopened), projectSummary(session));
  assert.deepEqual(manifest(saveSession(reopened)), data);
});

test('unformatted empty tables still require a counted marker and valid cell coordinates', async () => {
  const session = await draft();
  const { book } = session;
  book.insertTable(book.blocks[1], 1, 2);
  const saved = saveSession(session);
  const data = manifest(saved);
  assert.deepEqual(data.edits, [{ tableCells: 2 }]);
  const [a, b] = data.insertions;
  assert.equal(a.text, '');
  assert.equal(b.text, '');
  const copy = await openSession('空表.paperalong', saved);
  assert.deepEqual(copy.book.blocks.map(contents), book.blocks.map(contents));
  const first = copy.book.blocks[2];
  copy.book.resizeTable(first, 2, 2);
  const adjacent = copy.book.insertTable(copy.book.blocks[1], 1, 1);
  assert.notEqual(first.cell?.table, adjacent.cell?.table);
  const updated = await openSession('续写.paperalong', saveSession(copy));
  assert.deepEqual(updated.book.blocks.map(contents), copy.book.blocks.map(contents));
  await rejectChanges(saved, [
    { edits: [] },
    { edits: [{ tableCells: 1 }] },
    { edits: [...data.edits, ...data.edits] },
    { insertions: [a, { ...b, cell: a.cell }] },
    { insertions: [a, { ...b, cell: undefined }] },
    { insertions: [a, { ...b, cell: null }] },
    { insertions: [a, { ...b, cell: { ...b.cell, table: 0 } }] },
  ]);
});

test('invalid format records never silently discard text edits or attach to another block', async () => {
  const session = await draft();
  const block = session.book.blocks[1];
  session.book.formatRange(block, 0, block, 3, { alignment: 'center' });
  const saved = saveSession(session);
  const [style] = manifest(saved).edits;
  await rejectChanges(saved, [
    { version: 2, edits: [style] },
    { edits: [style, style] },
    { edits: [{ ...style, index: -1 }] },
    { edits: [{ ...style, after: '不应丢失' }] },
    { edits: [{ ...style, format: { runs: [{ start: 0, end: 10000, bold: true }] } }] },
    { edits: [{ ...style, format: { tableBorder: 'grid' } }] },
  ]);
  const tex = await openSession('paper.tex', strToU8('引言\n结果'));
  await rejectChanges(saveSession(tex), [{ version: 4, edits: [style] }]);
});
