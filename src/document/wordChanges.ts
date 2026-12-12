import { diffChars } from 'diff';
import type { Block, RunStyle, WordRun, WordFont, Span } from './model.ts';
import { insertionStyle, spliceFormat } from './format.ts';

export const readOnly = '这里含有复杂结构，可选中文字讨论，请在 Word 中调整原件。';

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

// Keep runs separate even when their only difference is a colour, typeface
// or character spacing. Never copy the paragraph's own runs into a child.
const fontKeys: (keyof WordFont)[] = [
  'font',
  'eastAsia',
  'sizePt',
  'color',
  'background',
  'spacingPt',
  'bold',
  'italic',
  'underline',
  'strike',
  'vertical',
  'caps',
  'smallCaps',
];

export function addStyle(styles: WordRun[], next: WordRun) {
  if (next.end <= next.start) return;
  const last = styles.at(-1);
  if (last?.end === next.start && fontKeys.every((key) => last[key] === next[key])) last.end = next.end;
  else styles.push(next);
}

// Compact emphasis ranges are still used in the reflow and comparison views.
export function emphasis(runs: WordRun[]) {
  const styles: RunStyle[] = [];
  for (const r of runs) {
    if (!(r.bold || r.italic || r.strike || r.underline || r.vertical)) continue;
    const span: RunStyle = { start: r.start, end: r.end };
    if (r.bold) span.bold = true;
    if (r.italic) span.italic = true;
    if (r.strike) span.strike = true;
    if (r.underline) span.underline = true;
    if (r.vertical) span.vertical = r.vertical;
    addStyle(styles, span);
  }
  return styles.length ? styles : undefined;
}

function oneRun(style: WordFont, text: string): WordRun[] {
  if (!text) return [];
  const font = Object.fromEntries(fontKeys.map((key) => [key, style[key]]));
  return [{ start: 0, end: text.length, ...font }];
}

export function continueStyle(block: Block, anchor?: Pick<Block, 'word' | 'alignment' | 'firstLineEm'>) {
  if (!anchor?.word) return block;
  const runs = oneRun(anchor.word, block.text);
  block.word = { ...anchor.word, runs };
  block.styles = emphasis(runs);
  block.alignment = anchor.alignment;
  block.firstLineEm = anchor.firstLineEm;
  return block;
}

export function updateStyles(before: Block, after: Block) {
  // Newly inserted paragraphs have no original in the package. Their cached
  // runs may already contain overrides; start with the paragraph font instead.
  const source = before.format?.runs && before.word ? [] : (before.word?.runs ?? before.styles);
  if (!source) return;
  const runs =
    before.word && source.length <= 1
      ? oneRun(source[0] ?? before.word, after.text)
      : editedRuns(before, after, source);
  if (before.word) after.word = { ...before.word, runs };
  after.styles = emphasis(runs);
}

// AI changes can replace several unrelated phrases in a single selection.
// Apply patches backwards to preserve explicit formatting in unchanged gaps.
export function movedFormat(before: Block, after: Block, target: Span) {
  let format = before.format;
  if (!format?.runs) return format;
  // Never let a repeated letter outside the selection affect the diff.
  function selected(b: Block) {
    const start = target.start,
      end = target.end + b.text.length - before.text.length;
    return {
      ...b,
      text: b.text.slice(start, end),
      guards: b.guards
        .filter((g) => g.start >= start && g.end <= end)
        .map((g) => ({ ...g, start: g.start - start, end: g.end - start })),
    };
  }
  for (const patch of patches(selected(before), selected(after)).reverse()) {
    const start = target.start + patch.start,
      end = target.start + patch.end;
    const font = insertionStyle(before, start, patch.bias === 'right');
    format = spliceFormat(format, start, patch.text.length, font, { format, end });
  }
  return format;
}

// Resolve only properties explicitly changed by the writer. The source
// styles continue to determine the rest, including each script and theme.
export function projectFormat(block: Block) {
  const f = block.format;
  if (!f) return;
  const word = (block.word = { ...(block.word ?? { sizePt: 11, runs: [] }) });
  if (f.alignment) block.alignment = f.alignment;
  if (f.line !== undefined) {
    word.line = f.line;
    word.lineRule = 'auto';
    word.linePt = undefined;
  }
  if (f.firstLineEm !== undefined) {
    block.firstLineEm = word.firstLineEm = f.firstLineEm;
    word.firstLinePt = undefined;
  }
  if (f.beforePt !== undefined) word.beforePt = f.beforePt;
  if (f.afterPt !== undefined) word.afterPt = f.afterPt;
  if (!f.runs) return;
  const base = word.runs.length ? word.runs : (block.styles ?? oneRun(word, block.text));
  const offsets = [0, block.text.length];
  for (const s of [...base, ...f.runs]) offsets.push(s.start, s.end);
  offsets.sort((a, b) => a - b);
  const runs: WordRun[] = [];
  let i = 0,
    j = 0;
  for (let k = 1; k < offsets.length; k++) {
    const start = offsets[k - 1],
      end = offsets[k];
    if (start === end) continue;
    while (base[i]?.end <= start) i++;
    while (f.runs[j]?.end <= start) j++;
    const source = base[i]?.start <= start ? base[i] : undefined;
    const patch = f.runs[j]?.start <= start ? f.runs[j] : undefined;
    const vertical = patch?.vertical ?? source?.vertical;
    const run: WordRun = {
      ...source,
      ...patch,
      start,
      end,
      vertical: vertical === 'baseline' ? undefined : vertical,
    };
    if (patch?.font) run.eastAsia = patch.font;
    addStyle(runs, run);
  }
  word.runs = runs;
  block.styles = emphasis(runs);
}

// Match Core's insertion affinity, keeping existing spans around each
// change, including spans that cross the selection.
function editedRuns(before: Block, after: Block, source: WordRun[]) {
  const result: WordRun[] = [];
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
  return result;
}
