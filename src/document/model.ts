import { continueStyle, updateStyles } from './wordChanges.ts';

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
  if (candidate.length > MAX_SELECTION * 2) return '建议过长，请缩小选择范围。';
  if (candidate.includes('\n')) {
    const { block, start } = target;
    if (block.readonly) return block.readonly;
    if (block.cell || block.noInsert || block.guards.some((guard) => guard.end > start))
      return '此处换行会影响表格或受保护内容，请保留原有结构。';
    candidate = candidate.replace(/\r?\n/gu, ' ');
  }
  return checkBlockText(target, candidate);
}

// Serialized blocks never contain structural line breaks.
export function checkBlockText(
  target: Target,
  candidate: string,
  allowBlank = false,
): string | undefined {
  if (target.block.readonly) return target.block.readonly;
  if (!allowBlank && !candidate.trim()) return '请保留正文内容。';
  if (candidate.length > MAX_SELECTION * 2) return '建议过长，请缩小选择范围。';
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
  return after;
}

type Kept = Span & { block: Block; shift: number };
export type Edit = {
  before: Target;
  after: Target;
  structural?: true;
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
};
export type Insertion = { index: number; text: string };

// New paragraphs are plain text in memory. Only the TeX exporter escapes
// them. A user typing a percent sign should never create a source comment.
export function paragraphs(text: string) {
  if (text.length > 32000) throw Error('一次最多可添加 32000 字。');
  const lines = text
    .split(/[\r\n\u2028\u2029]+/u)
    .map((s) => s.trim())
    .filter(Boolean);
  return lines.map((line) => makeParagraph('', line));
}

function makeParagraph(id: string, text: string): Block {
  const block: Block = { id, text, guards: [], kind: 'prose' };
  const problem = checkBlockText(targetFor(block), text, true);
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
  // Keep notes and discussions attached to removed text navigable, without
  // reattaching them to a new paragraph that happens to use the same words.
  private readonly detached = new Map<string, string>();
  private serial = 0;
  private past: Change[] = [];
  private future: Change[] = [];
  private saved: Block[];
  lastEdit?: Edit;

  constructor(file: DocumentFile) {
    this.file = file;
    this.blocks = file.blocks.slice();
    this.saved = this.blocks.slice();
    file.blocks.forEach((b) => this.originals.set(b.id, b));
    this.reindex();
  }
  private reindex() {
    this.indices.clear();
    this.blocks.forEach((b, index) => this.indices.set(b.id, index));
  }
  get dirty() {
    return (
      this.blocks.length !== this.saved.length ||
      this.blocks.some((b, i) => b.id !== this.saved[i].id || b.text !== this.saved[i].text)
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
    this.saved = this.blocks.slice();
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
    return !block.readonly && !block.cell && !block.noInsert && this.get(block.id) === block;
  }
  private identify(b: Block, anchor: Block) {
    const source = this.original(anchor) ?? anchor;
    continueStyle(b, source.kind === 'prose' ? source : this.file.wordDefault);
    b.id = 'added-' + ++this.serial;
    return b;
  }
  insertAfter(block: Block, text: string) {
    if (!this.canInsertAfter(block)) throw Error('请在可编辑的正文中继续写作。');
    const added = paragraphs(text).map((b) => this.identify(b, block));
    if (!added.length) throw Error('请先输入内容。');
    return this.push({
      structural: true,
      index: this.indices.get(block.id)! + 1,
      added,
      before: targetFor(block),
      after: targetFor(added[0]),
    });
  }
  // Coordinates refer to the current document. Never replay against another
  // revision, and validate the complete replacement before touching history.
  replaceRange(first: Block, start: number, last: Block, end: number, text: string, typing = false) {
    const index = this.indices.get(first.id),
      to = this.indices.get(last.id);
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
    const structural = index !== to || lines.length > 1;
    if (structural && !this.canInsertAfter(first)) throw Error('表格或受保护内容中不能添加或删除换行。');
    for (let i = index + 1; i <= to; i++) {
      const block = this.blocks[i];
      if (!removable(block) || (first.kind !== 'prose' && this.original(block)))
        throw Error('选区跨过标题、表格或受保护内容，请保留原有结构。');
    }
    const cut = targetFor(first, start, structural ? first.text.length : end);
    if (cut.guards.length) throw Error('请保留公式、引用和批注等受保护内容。');
    if (structural) lines[lines.length - 1] += last.text.slice(end);
    const original = this.original(first);
    const changed = applyCandidate(first, cut, lines[0], original, true);
    const head =
      changed.text === first.text && (!structural || start === first.text.length) ? first : changed;
    if (head !== first) {
      const issue = checkBlockText(targetFor(original ?? first), targetFor(head).original, true);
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
    const tail = lines.slice(1).map((line) => makeParagraph('', line));
    const added = [head, ...tail.map((line) => this.identify(line, first))];
    const block = added.at(-1)!;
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
    for (const [index, block] of this.file.blocks.entries()) {
      if (removed.has(index)) {
        const prior = this.file.blocks[index - 1];
        if (!prior || !this.canInsertAfter(prior) || prior.kind !== 'prose' || !removable(block))
          throw Error('无法恢复合并的文字。');
        continue;
      }
      result.push(block);
      while (items[i]?.index === result.length) {
        if (!this.canInsertAfter(block) || typeof items[i].text !== 'string')
          throw Error('无法恢复新增内容。');
        result.push(this.identify(makeParagraph('', items[i++].text), block));
      }
    }
    if (i !== items.length) throw Error('新增内容的位置无效。');
    this.blocks.length = 0;
    for (const b of result) this.blocks.push(b);
    this.reindex();
  }
  apply(target: Target, text: string, allowBlank = false) {
    const index = this.indices.get(target.block.id);
    if (index == null) throw new Error('找不到原文，请重新选择。');
    const before = this.blocks[index];
    const after = applyCandidate(before, target, text, this.original(before), allowBlank);
    if (before.text === after.text) {
      this.lastEdit = undefined;
      return before;
    }
    return this.push({
      index,
      before: target,
      after: targetFor(after, target.start, target.end + after.text.length - before.text.length),
    });
  }
  restore(block: Block) {
    const index = this.indices.get(block.id);
    if (index == null || this.blocks[index] !== block) throw Error('原文已变化，请重新查看改动。');
    const original = this.original(block);
    if (!original)
      return this.push({
        structural: true,
        index,
        removed: [block],
        before: targetFor(block),
        after: targetFor(this.blocks[index - 1]),
      });
    if (original.text === block.text) {
      this.lastEdit = undefined;
      return block;
    }
    return this.push({ index, before: targetFor(block), after: targetFor(original) });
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
    if (structural) {
      const added = (reverse ? change.removed : change.added) ?? [];
      const removed = (reverse ? change.added : change.removed) ?? [];
      if (change.cutEnd !== undefined)
        passages = reflow(
          removed,
          added,
          change.before.start,
          reverse ? change.after.end : change.cutEnd,
          reverse ? change.cutEnd : change.after.end,
        );
      this.blocks.splice(index, removed.length, ...added);
      for (const b of removed) this.detached.set(b.id, after.block.id);
      for (const b of added) this.detached.delete(b.id);
      this.reindex();
    } else {
      this.blocks[index] = after.block;
    }
    this.lastEdit = { before, after, structural, passages };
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
