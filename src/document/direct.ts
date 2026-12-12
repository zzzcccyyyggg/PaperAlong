import { checkCandidate, MAX_SELECTION, targetFor, type Block } from './model.ts';

export function canType(block: Block) {
  return (
    !block.readonly &&
    !block.guards.length &&
    !!block.text.trim() &&
    block.text.length <= MAX_SELECTION * 2 &&
    !checkCandidate(targetFor(block), block.text)
  );
}

// Keep notes, questions and drafts outside the actual edit attached. Pure
// deletions need some adjacent text because a candidate cannot be empty.
// Repeated letters can make several edit locations plausible. Cover all of
// them instead of silently moving a note to the wrong occurrence.
export function changedRange(block: Block, value: string) {
  const old = block.text;
  let left = 0,
    right = 0;
  const n = Math.min(old.length, value.length);
  while (left < n && old[left] === value[left]) left++;
  while (right < n && old.at(-1 - right) === value.at(-1 - right)) right++;
  const start = Math.min(left, n - right);
  right = Math.min(right, n - left);
  left = start;
  // Include a neighbouring character when the change is only an insertion,
  // deletion or whitespace. Don't split a surrogate pair at either edge.
  if (left + right === old.length || !value.slice(left, value.length - right).trim()) {
    if (right) {
      do {
        right--;
      } while (right && /\s/u.test(value[value.length - right - 1]));
    }
    if (!right && !value.slice(left).trim()) {
      while (left && /\s/u.test(value[left - 1])) left--;
      if (left) left--;
    } else if (left + right === old.length && left) left--;
  }
  if (left && /[\ud800-\udbff]/.test(old[left - 1])) left--;
  if (right && /[\udc00-\udfff]/.test(old[old.length - right])) right--;
  return {
    target: targetFor(block, left, old.length - right),
    replacement: value.slice(left, value.length - right),
  };
}
