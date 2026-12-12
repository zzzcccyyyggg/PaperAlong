import { checkCandidate, targetFor, type Block, type Manuscript, type Target } from './model.ts';

// A multi-paragraph quote is a snapshot, never a mutable document block.
// Keep identities as well as offsets so an outstanding AI answer cannot
// overwrite a later edit, even when two passages have identical text.
export type Passage = { first: Block; start: number; last: Block; end: number; blocks: Block[] };

export function currentPassage(blocks: Block[], p: Passage) {
  const i = blocks.indexOf(p.first);
  return i >= 0 && p.blocks.every((b, j) => blocks[i + j] === b);
}

export function replaceSelection(book: Manuscript, target: Target, text: string) {
  const issue = checkCandidate(target, text);
  if (issue) throw Error(issue);
  const p = target.passage;
  if (p) {
    if (!currentPassage(book.blocks, p)) throw Error('原文已变化，请重新选择。');
    return book.replaceRange(p.first, p.start, p.last, p.end, text).block;
  }
  if (text.includes('\n'))
    return book.replaceRange(target.block, target.start, target.block, target.end, text).block;
  return book.apply(target, text);
}

export function quotePassage(p: Passage): Target {
  const text = p.blocks
    .map((block, i) =>
      targetFor(
        block,
        i === 0 ? p.start : 0,
        block === p.last ? p.end : block.text.length,
      ).original.replace(/⟦\d+⟧/gu, '〔受保护内容〕'),
    )
    .join('\n');
  const protectedText = p.blocks.some(
    (b, i) =>
      b.readonly ||
      b.cell ||
      b.guards.length ||
      b.kind !== 'prose' ||
      b.noInsert ||
      (i > 0 && b.noMergeBefore),
  );
  const block: Block = {
    id: p.first.id,
    kind: 'prose',
    text,
    guards: [],
    readonly: protectedText ? '选文包含受保护的内容，可以讨论。' : undefined,
  };
  return { ...targetFor(block), passage: p };
}
