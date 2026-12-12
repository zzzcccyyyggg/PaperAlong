import { diffChars } from 'diff';
import type { Block, RunStyle } from './model.ts';

export const readOnly = '这段含复杂结构，可选文讨论，请在 Word 中调整原件。';

type Patch = { start: number; end: number; text: string; bias: 'left' | 'right' };

// Diff the editable gaps independently. A repeated string on the other side of
// a field must never be mistaken for the text at the current cursor.
export function patches(before: Block, after: Block): Patch[] {
  if (before.readonly || before.guards.length !== after.guards.length) throw new Error(readOnly);
  let a = 0,
    b = 0;
  const changes: Patch[] = [];
  for (let i = 0; i <= before.guards.length; i++) {
    const left = before.guards[i],
      right = after.guards[i];
    const from = before.text.slice(a, left?.start),
      to = after.text.slice(b, right?.start);
    if (from !== to) {
      // Insert beside existing prose, never inside a preceding protected field.
      const insertionBias = (at: number) => (at === a && from.length ? 'right' : 'left');
      const pieces = diffChars(from, to, { maxEditLength: 1800 });
      if (!pieces) changes.push({ start: a, end: a + from.length, text: to, bias: insertionBias(a) });
      else {
        let cursor = a;
        let patch: Patch | undefined;
        for (const c of pieces) {
          if (!c.added && !c.removed) {
            cursor += c.value.length;
            patch = undefined;
            continue;
          }
          if (!patch) {
            patch = { start: cursor, end: cursor, text: '', bias: insertionBias(cursor) };
            changes.push(patch);
          }
          if (c.removed) {
            cursor += c.value.length;
            patch.end = cursor;
            patch.bias = 'right';
          }
          if (c.added) patch.text += c.value;
        }
      }
    }
    if (left) {
      if (before.text.slice(left.start, left.end) !== after.text.slice(right.start, right.end))
        throw new Error(readOnly);
      a = left.end;
      b = right.end;
    }
  }
  return changes;
}

// Match Core's insertion affinity. Keep existing spans around each change,
// including spans that cross the selection, and coalesce equivalent neighbours.
export function addStyle(styles: RunStyle[], next: RunStyle) {
  if (next.end <= next.start) return;
  const last = styles.at(-1);
  if (
    last?.end === next.start &&
    last.bold === next.bold &&
    last.italic === next.italic &&
    last.vertical === next.vertical &&
    last.strike === next.strike &&
    last.underline === next.underline
  )
    last.end = next.end;
  else styles.push(next);
}

export function editedStyles(before: Block, after: Block) {
  const source = before.styles!;
  const result: RunStyle[] = [];
  let i = 0,
    cursor = 0,
    shift = 0;
  function preserve(to: number) {
    while (i < source.length && source[i].start < to) {
      const span = source[i];
      addStyle(result, {
        ...span,
        start: Math.max(span.start, cursor) + shift,
        end: Math.min(span.end, to) + shift,
      });
      if (span.end > to) break;
      i++;
    }
  }
  for (const { start, end, text, bias } of patches(before, after)) {
    preserve(start);
    const anchor = bias === 'left' ? start - 1 : start;
    const span = source[i]?.start <= anchor ? source[i] : source[i - 1];
    if (text && span && span.start <= anchor && anchor < span.end)
      addStyle(result, { ...span, start: start + shift, end: start + shift + text.length });
    cursor = end;
    shift += text.length - (end - start);
  }
  preserve(before.text.length);
  return result.length ? result : undefined;
}
