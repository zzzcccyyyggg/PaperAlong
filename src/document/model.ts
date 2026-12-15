import { continueStyle, updateStyles, movedFormat, projectFormat } from './wordChanges.ts';
import {
  checkDimensions,
  checkedCell,
  checkedFormat,
  checkTables,
  insertionStyle,
  overlay,
  paragraphOf,
  sameCell,
  spliceFormat,
  splitPatch,
  validateFont,
  type FontPatch,
  type FormatPatch,
  type SavedFormat,
  type WordFormat,
} from './format.ts';

export type Span = { start: number; end: number };
export interface Guard extends Span {
  label: string;
  type: 'cite' | 'math' | 'object' | 'command' | 'comment' | 'revision';
  formula?: string;
  picture?: { mime: string; bytes: Uint8Array; widthPt?: number; heightPt?: number };
}

export interface RunStyle extends Span {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  vertical?: 'super' | 'sub';
}

// A resolved Word font describes both scripts in a single native run. Sizes
// and spacing are in points; text offsets always remain UTF-16 positions.
export interface WordFont extends Omit<RunStyle, keyof Span> {
  font?: string;
  eastAsia?: string;
  sizePt?: number;
  color?: string;
  background?: string;
  spacingPt?: number;
  caps?: boolean;
  smallCaps?: boolean;
}

export type WordRun = WordFont & Span;

export interface WordParagraph extends WordFont {
  runs: WordRun[];
  line?: number;
  linePt?: number;
  lineRule?: 'auto' | 'exact' | 'atLeast';
  beforePt?: number;
  afterPt?: number;
  leftPt?: number;
  rightPt?: number;
  firstLinePt?: number;
  leftEm?: number;
  rightEm?: number;
  firstLineEm?: number;
  shading?: string;
}

export interface Block {
  id: string;
  kind: 'title' | 'heading' | 'subheading' | 'prose' | 'caption' | 'cell' | 'subtitle';
  text: string;
  guards: Guard[];
  // Presentation only. Run boundaries never add model offsets or guard tokens.
  styles?: RunStyle[];
  word?: WordParagraph;
  format?: WordFormat;
  alignment?: 'left' | 'right' | 'center' | 'justify';
  firstLineEm?: number;
  readonly?: string;
  latex?: boolean;
  noInsert?: boolean;
  noMergeBefore?: boolean;
  cell?: { table: number; row: number; col: number };
}

export interface DocumentFile {
  name: string;
  format: 'docx' | 'tex';
  blocks: Block[];
  wordLayout?: import('./wordLayout.ts').WordLayout;
  wordDefault?: Pick<Block, 'word' | 'alignment' | 'firstLineEm'>;
  export(blocks: Block[], tracked: boolean): Uint8Array;
}

export interface Target extends Span {
  block: Block;
  guards: Guard[];
  original: string;
  passage?: import('./passage.ts').Passage;
}

export const tokenPattern = /⟦(\d+)⟧/gu;
export const gapSeparator = /⟦\d+⟧/gu;
export const MAX_FILE = 20 * 1024 * 1024;
export const MAX_SELECTION = 6000;
const maxLine = MAX_SELECTION * 2;
const lineTooLong = '单行最多可输入 ' + maxLine + ' 字，请分成多行。';

export function openable(name: string, size: number) {
  if (!/\.(docx|tex)$/i.test(name))
    throw new Error('请选择 .docx、UTF-8 编码的 .tex 或 .paperalong 工作稿。');
  if (size === 0 || size > MAX_FILE) throw new Error('文件为空或超过 20 MB，请检查后再打开。');
}

export function targetFor(block: Block, start = 0, end = block.text.length): Target {
  const guards = block.guards.filter((g) => g.start < end && g.end > start);
  if (guards.length) {
    start = Math.min(start, guards[0].start);
    end = Math.max(end, guards.at(-1)!.end);
  }
  let cursor = start;
  let original = '';
  guards.forEach((g, i) => {
    original += block.text.slice(cursor, g.start) + '⟦' + (i + 1) + '⟧';
    cursor = g.end;
  });
  return { block, start, end, guards, original: original + block.text.slice(cursor, end) };
}

export function displayText(target: Target, text = target.original) {
  return text.replace(tokenPattern, (token, n) => target.guards[Number(n) - 1]?.label ?? token);
}

// A replacement may introduce line breaks even when the original selection
// contained none. Each resulting block is validated separately on commit.
export function checkCandidate(target: Target, candidate: string) {
  candidate = candidate.replace(/\r\n/gu, '\n');
  if (candidate.length > MAX_SELECTION * 2) return '建议过长，请缩小选择范围。';
  // The unselected ends also have to fit in the saved line. A passage
  // carries a synthetic quote, so measure against its real endpoints.
  const p = target.passage;
  const left = p?.start ?? targetFor(target.block, 0, target.start).original.length;
  const right = p
    ? p.last.text.length - p.end
    : targetFor(target.block).original.length - left - target.original.length;
  if (candidate.includes('\n')) {
    const { block, start } = target;
    if (block.readonly) return block.readonly;
    if (block.cell || block.noInsert || block.guards.some((guard) => guard.end > start))
      return '此处换行会影响表格或受保护内容，请保留原有结构。';
    if (
      left + candidate.indexOf('\n') > maxLine ||
      right + candidate.length - candidate.lastIndexOf('\n') - 1 > maxLine
    )
      return lineTooLong;
    candidate = candidate.replace(/\n/gu, ' ');
  } else if (left + candidate.length + right > maxLine) return lineTooLong;
  return checkBlockText(target, candidate);
}

// Serialized blocks never contain structural line breaks.
export function checkBlockText(
  target: Target,
  candidate: string,
  allowBlank = false,
  limit = maxLine,
): string | undefined {
  if (target.block.readonly) return target.block.readonly;
  if (!allowBlank && !candidate.trim()) return '请保留正文内容。';
  if (candidate.length > limit) return lineTooLong;
  if (/[\ud800-\udfff\ufffe\uffff]/u.test(candidate)) return '文字中包含无法保存的字符。';
  if (/[\u0000-\u001f\u007f\ufffc\u2028\u2029]/u.test(candidate)) return '这里不能插入换行或制表符。';
  if (target.block.latex && /[\\{}$%&_^#~]/u.test(candidate))
    return '请用普通文字修改，保留现有 LaTeX 命令。';
  if (target.block.latex && target.guards.at(-1)?.label.startsWith('%') && !candidate.endsWith('⟧'))
    return '请将行尾注释留在末尾。';
  const placeholders = [...candidate.matchAll(tokenPattern)];
  if (
    placeholders.length !== target.guards.length ||
    placeholders.some(([s], i) => s !== '⟦' + (i + 1) + '⟧') ||
    /[⟦⟧]/u.test(candidate.replace(tokenPattern, ''))
  ) {
    return '公式、引用和批注等标记须保持原有数量和顺序。';
  }
}

export function applyCandidate(
  block: Block,
  target: Target,
  candidate: string,
  original = block,
  allowBlank = false,
  overrides?: { format?: WordFormat },
): Block {
  if (target.block !== block) throw new Error('原文已经变化。请重新选择，以免覆盖最新内容。');
  const error = checkBlockText(target, candidate, allowBlank);
  if (error) throw new Error(error);
  const guards = block.guards.filter((g) => g.end <= target.start);
  let text = block.text.slice(0, target.start);
  let offset = 0;
  for (const match of candidate.matchAll(tokenPattern)) {
    text += candidate.slice(offset, match.index);
    const guard = target.guards[Number(match[1]) - 1];
    const start = text.length;
    text += block.text.slice(guard.start, guard.end);
    guards.push({ ...guard, start, end: text.length });
    offset = match.index + match[0].length;
  }
  text += candidate.slice(offset);
  const shift = text.length - target.end;
  for (const g of block.guards) {
    if (g.start >= target.end) guards.push({ ...g, start: g.start + shift, end: g.end + shift });
  }
  text += block.text.slice(target.end);
  const after = { ...block, text, guards };
  // Base formatting on the same source as DOCX export and private workspace
  // recovery, even after several edits or a replacement of an entire run.
  updateStyles(original, after);
  if (overrides?.format || block.format) {
    const format = overrides ? overrides.format : movedFormat(block, after, target);
    if (format) after.format = format;
    else delete after.format;
    projectFormat(after);
  }
  return after;
}

type Kept = Span & { block: Block; shift: number };
export type Edit = {
  before: Target;
  after: Target;
  structural?: true;
  formatting?: true;
  passages?: Edit[];
  kept?: Kept[];
};
type Change = Edit & {
  index: number;
  added?: Block[];
  removed?: Block[];
  // The end of the cut in the original last paragraph.
  cutEnd?: number;
  typedAt?: number;
  appearances?: AppearanceChange[];
};
const appearanceKeys = ['word', 'styles', 'format', 'alignment', 'firstLineEm'] as const;
type Appearance = Pick<Block, (typeof appearanceKeys)[number]>;
type AppearanceChange = { block: Block; before: Appearance; after: Appearance };
function appearance(block: Block): Appearance {
  return Object.fromEntries(
    appearanceKeys.filter((k) => Object.hasOwn(block, k)).map((k) => [k, block[k]]),
  );
}
function applyAppearance(block: Block, values: Appearance) {
  for (const key of appearanceKeys) if (!Object.hasOwn(values, key)) delete block[key];
  Object.assign(block, values);
}
export type Insertion = { index: number; text: string; cell?: Block['cell'] };

// New paragraphs are plain text in memory. Only the TeX exporter escapes
// them. A user typing a percent sign should never create a source comment.
export function paragraphs(text: string) {
  if (text.length > 32000) throw Error('一次最多可添加 32000 字。');
  // A blank draft is not a submission. Once there is prose, its indentation,
  // empty lines and final return are all intentional, as in direct editing.
  if (!text.trim()) return [];
  return text.split(/\r\n|[\r\n\u2028\u2029]/u).map((line) => makeParagraph('', line));
}

function makeParagraph(id: string, text: string, limit = maxLine): Block {
  const block: Block = { id, text, guards: [], kind: 'prose' };
  const problem = checkBlockText(targetFor(block), text, true, limit);
  if (problem) throw Error(problem);
  return block;
}

export function sameTarget(a?: Target, b?: Target) {
  const p = a?.passage,
    q = b?.passage;
  if (p || q)
    return !!(
      p &&
      q &&
      p.first === q.first &&
      p.last === q.last &&
      p.start === q.start &&
      p.end === q.end &&
      p.blocks.length === q.blocks.length &&
      p.blocks.every((item, i) => item === q.blocks[i])
    );
  return !!(a && b && a.block === b.block && a.start === b.start && a.end === b.end);
}

// Translate only ranges known to be unaffected. A stale suggestion must never
// follow an identical phrase elsewhere in the paragraph.
export function translate(target: Target, { before, after, structural, kept }: Edit) {
  if (structural || target.block !== before.block) return target;
  if (kept) {
    const part = kept.find((p) => p.start <= target.start && target.end <= p.end);
    return part ? targetFor(part.block, target.start + part.shift, target.end + part.shift) : target;
  }
  if (target.end <= before.start) return targetFor(after.block, target.start, target.end);
  if (target.start >= before.end) {
    const offset = after.end - before.end;
    return targetFor(after.block, target.start + offset, target.end + offset);
  }
  return target;
}

// Only the prefix and suffix of a multi-paragraph edit survive. Each source
// is mapped once, directly to the final destination, even for a split or join.
function reflow(from: Block[], to: Block[], start: number, end: number, caret: number): Edit[] {
  const result: Edit[] = [];
  const after = targetFor(to[0]);
  for (const [i, block] of from.entries()) {
    if (i === 0 && block === to[0]) continue;
    if (i === from.length - 1 && block === to.at(-1) && !end && !caret) continue;
    const kept: Kept[] = [];
    if (i === 0) kept.push({ block: to[0], start: 0, end: start, shift: 0 });
    if (i === from.length - 1)
      kept.push({ block: to.at(-1)!, start: end, end: block.text.length, shift: caret - end });
    result.push({ before: targetFor(block), after, kept });
  }
  return result;
}

function removable(block: Block) {
  return (
    block.kind === 'prose' &&
    !block.noMergeBefore &&
    !block.readonly &&
    !block.cell &&
    !block.noInsert &&
    !block.guards.length
  );
}

export function validOffset(block: Block, pos: number) {
  return (
    Number.isSafeInteger(pos) &&
    pos >= 0 &&
    pos <= block.text.length &&
    !(pos > 0 && /[\ud800-\udbff]/u.test(block.text[pos - 1]))
  );
}

// Collapse a run of keystrokes without collapsing the per-key notifications
// that keep notes and discussions attached to exactly the surviving text.
function combine(previous: Change, next: Change): Change | undefined {
  if (
    previous.typedAt === undefined ||
    next.typedAt === undefined ||
    next.typedAt - previous.typedAt > 1000 ||
    previous.after.block !== next.before.block
  )
    return;
  const { before, after } = previous;
  const a = next.before,
    b = next.after;
  if (before.start === before.end && a.start === a.end && a.start === after.end) {
    return { ...next, before, after: targetFor(b.block, after.start, b.end) };
  }
  if (
    after.start === after.end &&
    b.start === b.end &&
    (a.end === after.start || a.start === after.start)
  ) {
    return { ...next, before: targetFor(before.block, a.start, before.end + a.end - after.start) };
  }
}

export class Manuscript {
  readonly file: DocumentFile;
  readonly blocks: Block[];
  private readonly indices = new Map<string, number>();
  private readonly originals = new Map<string, Block>();
  private readonly initial = new WeakMap<Block, Block>();
  // Keep notes and discussions attached to removed text navigable, without
  // reattaching them to a new paragraph that happens to use the same words.
  private readonly detached = new Map<string, string>();
  private serial = 0;
  private tableSerial = 0;
  private readonly loadedTableIds = new Set<number>();
  private past: Change[] = [];
  private future: Change[] = [];
  private saved: Pick<Block, 'id' | 'text' | 'format'>[] = [];
  lastEdit?: Edit;

  constructor(file: DocumentFile) {
    this.file = file;
    // Text identity anchors notes, conversations and in-flight responses.
    // Presentation can change in place; never mutate the source snapshots.
    this.blocks = file.blocks.map((b) => {
      const live = { ...b };
      this.initial.set(b, live);
      this.originals.set(b.id, b);
      return live;
    });
    this.markSaved();
    this.reindex();
  }
  private reindex() {
    this.indices.clear();
    this.blocks.forEach((b, index) => this.indices.set(b.id, index));
  }
  get dirty() {
    return (
      this.blocks.length !== this.saved.length ||
      this.blocks.some(
        (b, i) =>
          b.id !== this.saved[i].id ||
          b.text !== this.saved[i].text ||
          (b.format !== this.saved[i].format &&
            JSON.stringify(b.format) !== JSON.stringify(this.saved[i].format)),
      )
    );
  }
  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
  beginSession() {
    this.past = [];
    this.future = [];
    this.lastEdit = undefined;
    this.markSaved();
  }
  markSaved() {
    this.saved = this.blocks.map(({ id, text, format }) => ({ id, text, format }));
    const latest = this.past.at(-1);
    if (latest) latest.typedAt = undefined;
  }
  get(id: string) {
    while (this.detached.has(id)) id = this.detached.get(id)!;
    return this.blocks[this.indices.get(id) ?? -1];
  }
  original(block: Block) {
    return this.originals.get(block.id);
  }
  canInsertAfter(block: Block) {
    block = this.initial.get(block) ?? block;
    return !block.readonly && !block.cell && !block.noInsert && this.get(block.id) === block;
  }
  private identify(b: Block, anchor: Block) {
    const source = this.original(anchor) ?? anchor;
    if (b.cell) continueStyle(b, this.file.wordDefault ?? { word: { runs: [], sizePt: 11 } });
    else continueStyle(b, source.kind === 'prose' ? source : this.file.wordDefault);
    b.id = 'added-' + ++this.serial;
    return b;
  }
  insertAfter(block: Block, text: string) {
    block = this.initial.get(block) ?? block;
    const at = this.indices.get(block.id)!;
    const afterTable =
      block.cell &&
      block.cell.table < 0 &&
      this.blocks[at] === block &&
      this.blocks[at + 1]?.cell?.table !== block.cell.table;
    if (!afterTable && !this.canInsertAfter(block)) throw Error('请在可编辑的正文中继续写作。');
    let anchor = at;
    while (afterTable && this.blocks[anchor].cell) anchor--;
    const lines = afterTable && !text ? [makeParagraph('', '')] : paragraphs(text);
    const source = this.blocks[anchor];
    const added = lines.map((b) => {
      this.identify(b, source);
      const paragraph = source.kind === 'prose' ? paragraphOf(source.format) : {};
      if (Object.keys(paragraph).length) {
        b.format = paragraph;
        projectFormat(b);
      }
      return b;
    });
    if (!added.length) throw Error('请先输入内容。');
    return this.push({
      structural: true,
      index: this.indices.get(block.id)! + 1,
      added,
      before: targetFor(block),
      after: targetFor(added[0]),
    });
  }
  private requireWord() {
    if (this.file.format !== 'docx') throw Error('请在 Word 文稿中调整格式或表格。');
  }
  private formatChanges(formats: SavedFormat[]) {
    this.requireWord();
    const seen = new Set<number>();
    const changes: AppearanceChange[] = [];
    for (const { index, format } of formats) {
      const block = this.blocks[index];
      if (!Number.isSafeInteger(index) || !block || seen.has(index)) throw Error('格式位置无效或重复。');
      seen.add(index);
      const next = checkedFormat(block, this.blocks[index - 1], format);
      if (JSON.stringify(block.format) === JSON.stringify(next)) continue;
      const changed = { ...block, format: next };
      projectFormat(changed);
      changes.push({ block, before: appearance(block), after: appearance(changed) });
    }
    return changes;
  }
  loadFormats(formats: SavedFormat[]) {
    if (!Array.isArray(formats)) throw Error('格式记录无效。');
    if (formats.length)
      for (const { block, after } of this.formatChanges(formats)) applyAppearance(block, after);
  }
  formatRange(first: Block, start: number, last: Block, end: number, patch: FormatPatch) {
    this.requireWord();
    first = this.initial.get(first) ?? first;
    last = this.initial.get(last) ?? last;
    const index = this.indices.get(first.id)!,
      to = this.indices.get(last.id)!;
    if (
      this.blocks[index] !== first ||
      this.blocks[to] !== last ||
      index > to ||
      !validOffset(first, start) ||
      !validOffset(last, end) ||
      (first === last && start > end)
    )
      throw Error('原文或光标位置已变化，请重新选择。');
    const { font, paragraph, cellFill, table } = splitPatch(patch);
    const tableStyle = Object.keys(table).length > 0;
    const changes = new Map<number, WordFormat>();
    for (let i = index; i <= to; i++) {
      const b = this.blocks[i];
      if (b.readonly) throw Error(b.readonly);
      if ((tableStyle || cellFill !== undefined) && (!b.cell || b.cell.table !== first.cell?.table))
        throw Error('请选择同一张表格中的单元格。');
      const format = overlay(
        b,
        i === index ? start : 0,
        i === to ? end : b.text.length,
        font,
        paragraph,
      );
      if (format) changes.set(i, format);
      if (cellFill !== undefined && (i === index || !sameCell(this.blocks[i - 1], b))) {
        let j = i;
        while (sameCell(this.blocks[j - 1], b)) j--;
        changes.set(j, { ...(changes.get(j) ?? this.blocks[j].format), cellFill });
      }
    }
    if (tableStyle) {
      let head = index;
      while (this.blocks[head - 1]?.cell?.table === first.cell!.table) head--;
      changes.set(head, { ...(changes.get(head) ?? this.blocks[head].format), ...table });
    }
    const appearances = this.formatChanges(
      Array.from(changes, ([index, format]) => ({ index, format })),
    );
    if (!appearances.length) this.lastEdit = undefined;
    else
      this.push({
        index,
        structural: true,
        formatting: true,
        appearances,
        before: targetFor(first, start, start),
        after: targetFor(last, end, end),
      });
    return first;
  }
  private cell(anchor: Block, table: number, row: number, col: number) {
    return this.identify({ ...makeParagraph('', ''), kind: 'cell', cell: { table, row, col } }, anchor);
  }
  insertTable(after: Block, rows: number, cols: number) {
    this.requireWord();
    after = this.initial.get(after) ?? after;
    if (!this.canInsertAfter(after)) throw Error('请将光标放到表格外的正文。');
    checkDimensions(rows, cols);
    while (this.loadedTableIds.has(this.tableSerial - 1)) this.tableSerial--;
    const id = --this.tableSerial;
    const added = Array.from({ length: rows * cols }, (_, i) =>
      this.cell(after, id, Math.floor(i / cols), i % cols),
    );
    return this.push({
      index: this.indices.get(after.id)! + 1,
      structural: true,
      added,
      before: targetFor(after),
      after: targetFor(added[0]),
    });
  }
  private tableRange(cell: Block) {
    this.requireWord();
    const table = cell.cell?.table;
    let start = this.indices.get(cell.id)!;
    if (table == null || table >= 0 || this.blocks[start] !== cell)
      throw Error('只能调整本次新增的表格。');
    let end = start + 1;
    while (this.blocks[start - 1]?.cell?.table === table) start--;
    while (this.blocks[end]?.cell?.table === table) end++;
    return { index: start, removed: this.blocks.slice(start, end), table };
  }
  resizeTable(cell: Block, rows: number, cols: number) {
    const { index, removed, table } = this.tableRange(cell);
    checkDimensions(rows, cols);
    const width = removed.at(-1)!.cell!.col + 1;
    if (cols === width && removed.length === rows * cols) {
      this.lastEdit = undefined;
      return cell;
    }
    if (removed.some((b) => (b.cell!.row >= rows || b.cell!.col >= cols) && b.text.length))
      throw Error('要移除的单元格中还有内容，请先移走文字。');
    const added = Array.from({ length: rows * cols }, (_, i) => {
      const r = Math.floor(i / cols),
        c = i % cols;
      return (c < width && removed[r * width + c]) || this.cell(cell, table, r, c);
    });
    return this.push({
      index,
      structural: true,
      removed,
      added,
      before: targetFor(cell),
      after: targetFor(added.includes(cell) ? cell : added[0]),
    });
  }
  // Coordinates refer to the current document. Never replay against another
  // revision, and validate the complete replacement before touching history.
  replaceRange(
    first: Block,
    start: number,
    last: Block,
    end: number,
    text: string,
    typing = false,
    font?: FontPatch,
  ) {
    if (font) {
      this.requireWord();
      validateFont(font);
    }
    first = this.initial.get(first) ?? first;
    last = this.initial.get(last) ?? last;
    const index = this.indices.get(first.id);
    let to = this.indices.get(last.id);
    if (
      index === undefined ||
      to === undefined ||
      index > to ||
      this.blocks[index] !== first ||
      this.blocks[to] !== last ||
      !validOffset(first, start) ||
      !validOffset(last, end) ||
      (first === last && start > end)
    )
      throw Error('原文或光标位置已变化，请重新选择。');
    if (first.readonly) throw Error(first.readonly);
    if (text.length > 32000) throw Error('一次最多可添加 32000 字。');
    const lines = text.split(/\r\n|[\r\n\u2028\u2029]/u);
    // A recovered insertion can exceed two normal lines. Permit a plain
    // split to shorten both halves, even if one needs another split.
    const limit =
      first.text.length > maxLine &&
      first === last &&
      !this.original(first) &&
      start === end &&
      lines.length === 2 &&
      !lines[0] &&
      !lines[1]
        ? first.text.length - 1
        : maxLine;
    const structural = index !== to || lines.length > 1;
    if (structural && !this.canInsertAfter(first)) throw Error('表格或受保护内容中不能添加或删除换行。');
    // Keep the title mark separate from the first body mark. A cut, Delete
    // or single-line replacement leaves a writable empty body, just like
    // creating a title-only document. Reuse it on Enter or paste-back.
    const body = this.blocks[1];
    const fillBlank =
      first.kind === 'title' &&
      to === 0 &&
      end === first.text.length &&
      lines.length > 1 &&
      this.blocks.length === 2 &&
      body.kind === 'prose' &&
      !body.text &&
      !body.guards.length &&
      this.canInsertAfter(body);
    if (fillBlank) {
      if (start === end && lines.length === 2 && !lines[0] && !lines[1]) {
        this.lastEdit = undefined;
        return { block: body, offset: 0 };
      }
      last = body;
      to = 1;
      end = 0;
    }
    const wholePaper =
      first.kind === 'title' &&
      index === 0 &&
      to > 0 &&
      to === this.blocks.length - 1 &&
      (start === 0 || fillBlank) &&
      end === last.text.length;
    const titleOnly = wholePaper && lines.length === 1;
    if (titleOnly) lines.push('');
    // Enter after a populated title inserts prose *before* the original
    // first body mark. Keep that mark when reducing the paper to fewer
    // lines, even if it is no longer the second visible line.
    const retained = wholePaper ? this.blocks.slice(1, lines.length) : [];
    if (wholePaper && !this.original(body)) {
      const original = this.blocks.find((block, i) => i > 0 && this.original(block));
      if (original && !retained.includes(original)) retained[retained.length - 1] = original;
    }
    const retainedMarks = wholePaper ? new Set(retained) : undefined;
    // At a fixed boundary, join added lines into the native paragraph.
    // Deleting its paragraph mark would also delete the original boundary.
    const keepLast =
      index < to &&
      lines.length === 1 &&
      last.noMergeBefore &&
      last.kind === 'prose' &&
      this.canInsertAfter(last) &&
      !last.guards.length &&
      this.blocks.slice(index, to).every((b) => !this.original(b) && removable(b));
    for (let i = index + 1; i <= to; i++) {
      const block = this.blocks[i];
      if (keepLast && block === last) continue;
      if (
        retainedMarks?.has(block) &&
        block.kind === 'prose' &&
        this.canInsertAfter(block) &&
        !block.guards.length
      )
        continue;
      if (!removable(block) || (!wholePaper && first.kind !== 'prose' && this.original(block)))
        throw Error('选区跨过标题、表格或受保护内容，请保留原有结构。');
    }
    const cut = targetFor(first, start, structural ? first.text.length : end);
    if (cut.guards.length) throw Error('请保留公式、引用和批注等受保护内容。');
    if (font && !structural && first.text.slice(start, end) === text) {
      this.formatRange(first, start, last, end, font);
      return { block: first, offset: end };
    }
    const style = insertionStyle(first, start, first !== last || start !== end, font);
    const suffix = { format: last.format, end };
    const headFormat = spliceFormat(
      keepLast ? { ...paragraphOf(last.format), runs: first.format?.runs } : first.format,
      start,
      lines[0].length,
      style,
      lines.length === 1 ? suffix : undefined,
    );
    const finalLength = lines.at(-1)!.length;
    if (structural) lines[lines.length - 1] += last.text.slice(end);
    const anchor = keepLast ? last : first;
    const original = this.original(anchor);
    const changed = keepLast
      ? applyCandidate(
          last,
          targetFor(last, 0, end),
          first.text.slice(0, start) + text,
          original,
          true,
          { format: headFormat },
        )
      : applyCandidate(first, cut, lines[0], original, true, { format: headFormat });
    const head =
      changed.text === anchor.text && (!structural || (keepLast ? !end : start === first.text.length))
        ? anchor
        : changed;
    if (head !== anchor) {
      const issue = checkBlockText(targetFor(original ?? anchor), targetFor(head).original, true, limit);
      if (issue) throw Error(issue);
    }
    if (!structural) {
      const offset = start + text.length;
      if (head === first) this.lastEdit = undefined;
      else
        this.push({
          index,
          before: cut,
          after: targetFor(head, start, offset),
          typedAt: typing && (start === end || !text) ? Date.now() : undefined,
        });
      return { block: head, offset };
    }
    const tail = lines.slice(1).map((line) => makeParagraph('', line, limit));
    const source = wholePaper ? last : first;
    const bodyStyle = wholePaper ? insertionStyle(last, last.text.length, false) : style;
    const added = [
      head,
      ...tail.map((line, i) => {
        if (retained[i]) {
          const existing = retained[i];
          return existing.text === line.text
            ? existing
            : applyCandidate(existing, targetFor(existing), line.text, this.original(existing), true);
        }
        this.identify(line, source);
        const final = i === tail.length - 1;
        const format = spliceFormat(
          source.kind === 'prose' ? paragraphOf(source.format) : undefined,
          0,
          final ? finalLength : line.text.length,
          bodyStyle,
          final ? suffix : undefined,
        );
        if (format) line.format = format;
        projectFormat(line);
        return line;
      }),
    ];
    const block = titleOnly ? head : added.at(-1)!;
    const offset = block.text.length - (last.text.length - end);
    this.push({
      index,
      structural: true,
      added,
      removed: this.blocks.slice(index, to + 1),
      cutEnd: end,
      before: targetFor(first, start, start),
      after: targetFor(block, offset, offset),
    });
    return { block, offset };
  }
  // The private file stores final indices in document order. Rebuild the
  // structure once before replaying edits or resolving any text anchors.
  loadInsertions(items: Insertion[], removed: ReadonlySet<number> = new Set()) {
    const result: Block[] = [];
    let i = 0;
    for (const [index, block] of this.blocks.entries()) {
      if (removed.has(index)) {
        const prior = this.blocks[index - 1];
        if (!prior || !this.canInsertAfter(prior) || prior.kind !== 'prose' || !removable(block))
          throw Error('无法恢复合并的文字。');
        continue;
      }
      result.push(block);
      while (items[i]?.index === result.length) {
        if (!this.canInsertAfter(block) || typeof items[i].text !== 'string')
          throw Error('无法恢复新增内容。');
        const { text, cell } = items[i++];
        // Older clients could save a partial rewrite without counting the
        // surrounding prose. Recover that text intact up to the paste limit,
        // while still rejecting structural characters and invalid markers.
        const addition = makeParagraph('', text, 32000);
        if (cell !== undefined) {
          this.requireWord();
          addition.cell = checkedCell(cell);
          addition.kind = 'cell';
          this.loadedTableIds.add(addition.cell.table);
        }
        result.push(this.identify(addition, block));
      }
    }
    if (i !== items.length) throw Error('新增内容的位置无效。');
    checkTables(result);
    this.blocks.length = 0;
    for (const b of result) this.blocks.push(b);
    this.reindex();
  }
  apply(target: Target, text: string, allowBlank = false) {
    const index = this.indices.get(target.block.id);
    if (index == null) throw new Error('找不到原文，请重新选择。');
    const before = this.blocks[index];
    if (this.initial.get(target.block) === before) target = targetFor(before, target.start, target.end);
    const after = applyCandidate(before, target, text, this.original(before), allowBlank);
    if (before.text === after.text) {
      this.lastEdit = undefined;
      return before;
    }
    const problem = checkBlockText(
      targetFor(this.original(before) ?? before),
      targetFor(after).original,
      true,
    );
    if (problem) throw Error(problem);
    return this.push({
      index,
      before: target,
      after: targetFor(after, target.start, target.end + after.text.length - before.text.length),
    });
  }
  restore(block: Block) {
    block = this.initial.get(block) ?? block;
    const index = this.indices.get(block.id);
    if (index == null || this.blocks[index] !== block) throw Error('原文已变化，请重新查看改动。');
    const original = this.original(block);
    if (!original && block.cell) {
      const { index: start, removed } = this.tableRange(block);
      return this.push({
        index: start,
        removed,
        structural: true,
        before: targetFor(block),
        after: targetFor(this.blocks[start - 1]),
      });
    }
    if (!original)
      return this.push({
        structural: true,
        index,
        removed: [block],
        before: targetFor(block),
        after: targetFor(this.blocks[index - 1]),
      });
    if (original.text === block.text) {
      if (block.format) {
        const target = targetFor(block);
        return this.push({
          index,
          before: target,
          after: target,
          structural: true,
          formatting: true,
          appearances: [{ block, before: appearance(block), after: appearance(original) }],
        });
      }
      this.lastEdit = undefined;
      return block;
    }
    return this.push({ index, before: targetFor(block), after: targetFor({ ...original }) });
  }
  private push(change: Change) {
    const previous = this.past.at(-1);
    const combined = previous && !this.future.length && combine(previous, change);
    if (combined) this.past[this.past.length - 1] = combined;
    else this.past.push(change);
    if (this.past.length > 100) this.past.shift();
    this.future = [];
    return this.perform(change);
  }
  private perform(change: Change, reverse = false) {
    const { index, structural } = change;
    const before = reverse ? change.after : change.before;
    const after = reverse ? change.before : change.after;
    let passages: Edit[] | undefined;
    if (change.appearances) {
      for (const item of change.appearances)
        applyAppearance(item.block, reverse ? item.before : item.after);
    } else if (structural) {
      const added = (reverse ? change.removed : change.added) ?? [];
      const removed = (reverse ? change.added : change.removed) ?? [];
      if (change.cutEnd !== undefined) {
        // A whole-document cut leaves the caret on the title, while the
        // replaced range ends on the following empty body line.
        const tail = change.added!.at(-1)!;
        const replacementEnd = change.after.block === tail ? change.after.end : tail.text.length;
        passages = reflow(
          removed,
          added,
          change.before.start,
          reverse ? replacementEnd : change.cutEnd,
          reverse ? change.cutEnd : replacementEnd,
        );
      }
      this.blocks.splice(index, removed.length, ...added);
      for (const b of removed) this.detached.set(b.id, after.block.id);
      for (const b of added) this.detached.delete(b.id);
      this.reindex();
    } else {
      this.blocks[index] = after.block;
    }
    this.lastEdit = { before, after, structural, passages, formatting: change.formatting };
    return after.block;
  }
  undo() {
    const change = this.past.pop();
    if (!change) return;
    this.future.push(change);
    return this.perform(change, true);
  }
  redo() {
    const change = this.future.pop();
    if (!change) return;
    change.typedAt = undefined;
    this.past.push(change);
    return this.perform(change);
  }
  export(tracked = false) {
    return this.file.export(this.blocks, tracked);
  }
}
