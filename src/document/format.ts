import type { Block, Span } from './model.ts';

// Only explicit overrides belong to the workspace. The source DOCX remains
// authoritative for everything else, including inherited and theme styles.
export type FontPatch = {
  font?: string;
  sizePt?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  vertical?: 'baseline' | 'super' | 'sub';
};
type Run = Span & FontPatch;
export type WordFormat = {
  runs?: Run[];
  alignment?: Block['alignment'];
  line?: number;
  firstLineEm?: number;
  beforePt?: number;
  afterPt?: number;
  cellFill?: string;
  tableBorder?: 'grid' | 'three' | 'none';
  tableWidth?: number;
};
export type FormatPatch = FontPatch & Omit<WordFormat, 'runs'>;
export type SavedFormat = { index: number; format: WordFormat };

const color = (v: unknown) => typeof v === 'string' && /^#[a-f0-9]{6}$/iu.test(v);
const bool = (v: unknown) => typeof v === 'boolean';
const range = (min: number, max: number) => (v: unknown) =>
  typeof v === 'number' && v >= min && v <= max;
const fontRules = {
  font: (v: unknown) =>
    typeof v === 'string' && v.length <= 160 && v.trim() === v && /^[\p{L}\p{M}\p{N} ._+-]+$/u.test(v),
  sizePt: (v: unknown) => typeof v === 'number' && v >= 1 && v <= 512 && Number.isInteger(v * 2),
  bold: bool,
  italic: bool,
  underline: bool,
  strike: bool,
  color,
  vertical: (v: unknown) => v === 'baseline' || v === 'super' || v === 'sub',
};
const paragraphRules = {
  alignment: (v: unknown) => v === 'left' || v === 'right' || v === 'center' || v === 'justify',
  line: range(0.5, 5),
  firstLineEm: range(-20, 20),
  beforePt: range(0, 240),
  afterPt: range(0, 240),
};
const formatRules = {
  ...paragraphRules,
  cellFill: color,
  tableBorder: (v: unknown) => v === 'grid' || v === 'three' || v === 'none',
  tableWidth: range(1, 100),
};
const rules = { ...fontRules, ...formatRules };
const fontKeys = Object.keys(fontRules) as (keyof FontPatch)[];
type Rules = Record<string, (v: unknown) => boolean>;

function check(v: unknown, allowed: Rules) {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.getPrototypeOf(v) !== Object.prototype ||
    !Object.keys(v).length ||
    Object.entries(v).some(([key, value]) => !Object.hasOwn(allowed, key) || !allowed[key](value))
  )
    throw Error('格式设置无效。');
}
export function validateFont(patch: FontPatch) {
  check(patch, fontRules);
}
function pick<T>(patch: object, fields: Rules): T {
  return Object.fromEntries(Object.entries(patch).filter(([key]) => Object.hasOwn(fields, key))) as T;
}
const fontOf = (patch: object) => pick<FontPatch>(patch, fontRules);
export const paragraphOf = (patch?: WordFormat) => pick<WordFormat>(patch ?? {}, paragraphRules);

export function splitPatch(patch: FormatPatch) {
  check(patch, rules);
  const { cellFill, tableBorder, tableWidth } = patch;
  const table: WordFormat = {};
  if (tableBorder !== undefined) table.tableBorder = tableBorder;
  if (tableWidth !== undefined) table.tableWidth = tableWidth;
  return { font: fontOf(patch), paragraph: paragraphOf(patch), cellFill, table };
}

function push(runs: Run[], run: Run) {
  if (run.start >= run.end) return;
  const last = runs.at(-1);
  if (last && last.end === run.start && fontKeys.every((k) => last[k] === run[k])) last.end = run.end;
  else runs.push(run);
}

function formatted(format: WordFormat, runs: Run[]) {
  const next = { ...format };
  if (runs.length) next.runs = runs;
  else delete next.runs;
  return Object.keys(next).length ? next : undefined;
}

// Split at the union of existing run, selection and guard boundaries. This
// allows formatting across a citation without styling or moving the field.
export function overlay(
  block: Block,
  start: number,
  end: number,
  font: FontPatch,
  paragraph: WordFormat,
) {
  const next: WordFormat = { ...block.format, ...paragraph };
  if (start === end || !Object.keys(font).length) return Object.keys(next).length ? next : undefined;
  const runs: Run[] = [];
  const source = block.format?.runs ?? [];
  const points = [start, end];
  for (const span of [...source, ...block.guards]) points.push(span.start, span.end);
  points.sort((a, b) => a - b);
  let style = 0,
    guard = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    if (a === b) continue;
    while (source[style]?.end <= a) style++;
    while (block.guards[guard]?.end <= a) guard++;
    if (block.guards[guard]?.start < b) continue;
    const active = source[style]?.start <= a ? source[style] : undefined;
    if (a >= start && b <= end) push(runs, { ...active, ...font, start: a, end: b });
    else if (active) push(runs, { ...active, start: a, end: b });
  }
  return formatted(next, runs);
}

// An edit preserves the exact unselected prefix and suffix. Resolve typing
// affinity once, even for identical adjacent characters or a multi-line paste.
export function insertionStyle(
  block: Block,
  start: number,
  replace: boolean,
  patch?: FontPatch,
): FontPatch {
  const at = replace || start === 0 ? start : start - 1;
  const run = block.format?.runs?.find((r) => r.start <= at && at < r.end);
  return { ...(run ? fontOf(run) : {}), ...patch };
}

export function spliceFormat(
  format: WordFormat | undefined,
  start: number,
  inputLength: number,
  font: FontPatch,
  suffix?: { format?: WordFormat; end: number },
) {
  const runs: Run[] = [];
  for (const run of format?.runs ?? []) {
    if (run.start >= start) break;
    push(runs, { ...run, end: Math.min(start, run.end) });
  }
  if (inputLength && Object.keys(font).length) push(runs, { start, end: start + inputLength, ...font });
  if (suffix) {
    const shift = start + inputLength - suffix.end;
    for (const run of suffix.format?.runs ?? []) {
      if (run.end <= suffix.end) continue;
      push(runs, { ...run, start: Math.max(suffix.end, run.start) + shift, end: run.end + shift });
    }
  }
  return formatted(format ?? {}, runs);
}

export function sameCell(a: Block | undefined, b: Block) {
  const x = a?.cell,
    y = b.cell;
  return !!(x && y && x.table === y.table && x.row === y.row && x.col === y.col);
}

// Validate the complete style list before applying any of it. Only the first
// paragraph of each cell/table may own its shared properties.
export function checkedFormat(block: Block, prev: Block | undefined, format: WordFormat) {
  if (block.readonly || !format || typeof format !== 'object' || Array.isArray(format))
    throw Error('此处不能应用格式。');
  const { runs, ...fields } = format;
  if (!runs || Object.keys(fields).length) check(fields, formatRules);
  if (fields.cellFill !== undefined && (!block.cell || sameCell(prev, block)))
    throw Error('单元格底纹位置无效。');
  if (
    (fields.tableWidth !== undefined || fields.tableBorder !== undefined) &&
    (!block.cell || prev?.cell?.table === block.cell.table)
  )
    throw Error('表格格式位置无效。');
  if (runs === undefined) return fields;
  if (!Array.isArray(runs) || !runs.length || runs.length > block.text.length)
    throw Error('文字格式范围无效。');
  let last = 0,
    guard = 0;
  const normalized: Run[] = [];
  for (const run of runs) {
    const { start, end, ...font } = run;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < last ||
      start >= end ||
      end > block.text.length ||
      /[\udc00-\udfff]/u.test(block.text[start]) ||
      /[\udc00-\udfff]/u.test(block.text[end])
    )
      throw Error('文字格式范围无效。');
    while (block.guards[guard]?.end <= start) guard++;
    if (block.guards[guard]?.start < end) throw Error('格式范围包含受保护内容。');
    validateFont(font);
    push(normalized, { start, end, ...font });
    last = end;
  }
  return { ...fields, runs: normalized };
}

export function checkDimensions(rows: number, cols: number) {
  if (
    !Number.isInteger(rows) ||
    !Number.isInteger(cols) ||
    rows < 1 ||
    rows > 100 ||
    cols < 1 ||
    cols > 30
  )
    throw Error('表格应有 1 到 100 行，1 到 30 列。');
}

export function checkedCell(value: NonNullable<Block['cell']>) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 3 ||
    !Number.isSafeInteger(value.row) ||
    !Number.isSafeInteger(value.col) ||
    !Number.isSafeInteger(value.table) ||
    value.table >= 0 ||
    value.table < -2147483647
  )
    throw Error('新增表格编号无效。');
  const { table, row, col } = value;
  checkDimensions(row + 1, col + 1);
  return { table, row, col };
}

// One contiguous rectangle per generated table. Positive IDs are reserved
// for tables from the original package and never accepted from insertions.
export function checkTables(blocks: Block[]) {
  const seen = new Set<number>();
  for (let i = 0; i < blocks.length; ) {
    const at = blocks[i].cell;
    if (!at || at.table >= 0) {
      i++;
      continue;
    }
    if (seen.has(at.table)) throw Error('表格编号重复。');
    seen.add(at.table);
    let cols = 0;
    while (blocks[i + cols]?.cell?.table === at.table && blocks[i + cols].cell!.row === 0) cols++;
    let count = 0;
    while (blocks[i]?.cell?.table === at.table) {
      const cell = blocks[i++].cell!;
      if (cell.row !== Math.floor(count / cols) || cell.col !== count % cols)
        throw Error('表格的行列不完整。');
      count++;
    }
    checkDimensions(count / cols, cols);
  }
}
