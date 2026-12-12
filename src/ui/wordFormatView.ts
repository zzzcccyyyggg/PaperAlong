import type { CSSProperties } from 'react';
import type { Block, Target, WordFont } from '../document/model';
import type { FontPatch } from '../document/format';
import type { Passage } from '../document/passage';
import type { WordCell } from '../document/wordLayout';

export type TypingFormat = { block: Block; offset: number; style: FontPatch };

export function targetSpan(t: Target): Passage {
  return t.passage ?? { first: t.block, last: t.block, start: t.start, end: t.end, blocks: [t.block] };
}

export function isCaret(p: Passage) {
  return p.first === p.last && p.start === p.end;
}

export function matches(p: Passage, typing?: TypingFormat) {
  return isCaret(p) && typing?.block === p.first && typing.offset === p.start;
}

function scriptFont(f: WordFont, text: string) {
  const east = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
  return (east ? f.eastAsia || f.font : f.font || f.eastAsia) || 'Times New Roman';
}

// Keep the toolbar tied to the actual Word run. A mixed selection doesn't
// acquire the typeface or point size of its first character.
export function currentFormat(p: Passage, typing?: TypingFormat) {
  let font: string | undefined, size: number | undefined;
  let mixedFont = false,
    mixedSize = false;
  let bold = true,
    italic = true,
    underline = true,
    strike = true;
  let color: string | undefined;
  let vertical: WordFont['vertical'] | 'baseline';
  let any = false;
  const collapsed = isCaret(p);
  const pending = matches(p, typing) ? typing!.style : undefined;
  for (const block of p.blocks) {
    const start = block === p.first ? p.start : 0;
    const end = block === p.last ? p.end : block.text.length;
    if (!collapsed && end === start) continue;
    const from = collapsed ? Math.max(0, start - 1) : start;
    const to = collapsed ? from + 1 : end;
    const w = block.word;
    const sample = (f: WordFont, text: string) => {
      const name = pending?.font ?? scriptFont(f, text);
      const points = pending?.sizePt ?? f.sizePt ?? w?.sizePt ?? 11;
      if (any && font !== name) mixedFont = true;
      if (any && size !== points) mixedSize = true;
      font = name;
      size = points;
      bold &&= pending?.bold ?? !!f.bold;
      italic &&= pending?.italic ?? !!f.italic;
      underline &&= pending?.underline ?? !!f.underline;
      strike &&= pending?.strike ?? !!f.strike;
      color ??= pending?.color ?? f.color ?? '#000000';
      const v = pending?.vertical ?? f.vertical;
      vertical = !any || vertical === v ? v : undefined;
      any = true;
    };
    if (w?.runs.length) {
      for (const r of w.runs) {
        if (r.start >= to) break;
        if (r.end > from) sample(r, block.text.slice(Math.max(from, r.start), Math.min(to, r.end)));
      }
    } else sample(w ?? {}, block.text.slice(from, to) || '文');
  }
  return {
    font: mixedFont ? undefined : font,
    size: mixedSize ? undefined : size,
    bold: any && bold,
    italic: any && italic,
    underline: any && underline,
    strike: any && strike,
    vertical,
    color,
    alignment: p.blocks.every((b) => b.alignment === p.first.alignment)
      ? (p.first.alignment ?? 'left')
      : undefined,
  };
}

export function cellView(
  head: Block,
  first: Block,
  row: number,
  rows: number,
  spec?: WordCell,
): CSSProperties {
  const border = head.format?.tableBorder ?? (head.cell!.table < 0 ? 'grid' : undefined);
  const style: CSSProperties = { ...spec?.style };
  if (first.format?.cellFill) style.backgroundColor = first.format.cellFill;
  if (border) {
    const edge = border === 'grid' ? '0.5pt solid #000' : 'none';
    style.borderTop = style.borderBottom = style.borderLeft = style.borderRight = edge;
    if (border === 'three') {
      if (row === 0) {
        style.borderTop = '1.5pt solid #000';
        style.borderBottom = '0.75pt solid #000';
      }
      if (row + (spec?.rowSpan ?? 1) === rows) style.borderBottom = '1.5pt solid #000';
    }
  }
  return style;
}
