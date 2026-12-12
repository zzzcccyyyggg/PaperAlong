import { gapSeparator, targetFor, type Block, type Target } from './model.ts';

export type Context = { before: string; after: string };

function nearbyText(block?: Block, start = 0, end = block?.text.length) {
  if (!block || block.readonly || block.cell || block.kind !== 'prose' || start === end) return '';
  return targetFor(block, start, end).original.replace(gapSeparator, '〔受保护内容〕').trim();
}

// A user can opt in to one request with the surrounding prose. Keep the
// reference out of the conversation history and omit fields and non-prose.
export function surrounding(blocks: Block[], target: Target): Context | undefined {
  const { block, start, end } = target;
  if (block.kind !== 'prose' || block.readonly || block.cell) return;
  const i = blocks.indexOf(block);
  if (i < 0) return;
  const before = [nearbyText(blocks[i - 1]), nearbyText(block, 0, start)]
    .filter(Boolean)
    .join('\n')
    .slice(-600)
    .replace(/^[\uDC00-\uDFFF]/u, '');
  const after = [nearbyText(block, end), nearbyText(blocks[i + 1])]
    .filter(Boolean)
    .join('\n')
    .slice(0, 600)
    .replace(/[\uD800-\uDBFF]$/u, '');
  return before || after ? { before, after } : undefined;
}

// A visual prompt for the reviewer, not a semantic validation of a result.
function quantities(text: string) {
  return (
    text
      .replace(gapSeparator, ' ')
      .normalize('NFKC')
      .replaceAll('−', '-')
      .match(
        /(?:(?:[<>]=?|[≤≥≈=])\s*)?[+±-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[Ee][+-]?\d+)?(?:\s*[%‰])?/gu,
      ) ?? []
  ).map((s) => s.replace(/\s/gu, ''));
}

export function numberChange(original: string, proposal: string) {
  const before = quantities(original),
    after = quantities(proposal);
  if (before.length === after.length && before.every((n, i) => n === after[i])) return;
  return { before, after };
}
