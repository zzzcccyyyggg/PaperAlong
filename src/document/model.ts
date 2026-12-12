import { editedStyles } from './wordChanges.ts';

export type Span = { start: number; end: number };
export interface Guard extends Span {
  label: string;
  type: 'cite' | 'math' | 'object' | 'command' | 'comment' | 'revision';
  formula?: string;
  picture?: { mime: string; bytes: Uint8Array };
}

export interface RunStyle extends Span {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  vertical?: 'super' | 'sub';
}

export interface Block {
  id: string;
  kind: 'title' | 'heading' | 'subheading' | 'prose' | 'caption' | 'cell' | 'subtitle';
  text: string;
  guards: Guard[];
  // Presentation only. Run boundaries never add model offsets or guard tokens.
  styles?: RunStyle[];
  alignment?: 'left' | 'right' | 'center' | 'justify';
  firstLineEm?: number;
  readonly?: string;
  latex?: boolean;
  noInsert?: boolean;
  cell?: { table: number; row: number; col: number };
}

export interface DocumentFile {
  name: string;
  format: 'docx' | 'tex';
  blocks: Block[];
  export(blocks: Block[], tracked: boolean): Uint8Array;
}

export interface Target extends Span {
  block: Block;
  guards: Guard[];
  original: string;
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

export function checkCandidate(target: Target, candidate: string): string | undefined {
  if (target.block.readonly) return target.block.readonly;
  if (!candidate.trim()) return '请保留正文内容。';
  if (candidate.length > MAX_SELECTION * 2) return '建议过长，请分段修改。';
  if (/[\ud800-\udfff\ufffe\uffff]/u.test(candidate)) return '段落包含无法保存的字符。';
  if (/[\u0000-\u001f\u007f\ufffc\u2028\u2029]/u.test(candidate))
    return '请保留段落结构，不要插入换行或制表符。';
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
): Block {
  if (target.block !== block) throw new Error('这段原文已经变化。请重新选择，以免覆盖最新内容。');
  const error = checkCandidate(target, candidate);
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
  if (original.styles) after.styles = editedStyles(original, after);
  return after;
}

export type Edit = { before: Target; after: Target; structural?: true };
type Change = Edit & { index: number; added?: Block[]; removed?: Block[] };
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
  const problem = checkCandidate(targetFor(block), text);
  if (problem) throw Error(problem);
  return block;
}

export function sameTarget(a?: Target, b?: Target) {
  return !!(a && b && a.block === b.block && a.start === b.start && a.end === b.end);
}

// Translate only ranges known to be unaffected. A stale suggestion must never
// follow an identical phrase elsewhere in the paragraph.
export function translate(target: Target, { before, after, structural }: Edit) {
  if (structural || target.block !== before.block) return target;
  if (target.end <= before.start) return targetFor(after.block, target.start, target.end);
  if (target.start >= before.end) {
    const offset = after.end - before.end;
    return targetFor(after.block, target.start + offset, target.end + offset);
  }
  return target;
}

// Every edit is one undo step. Track the edited range in both versions so the
// caret, conversations and undo history refer to the same passage.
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
  private identify(b: Block) {
    b.id = 'added-' + ++this.serial;
    return b;
  }
  insertAfter(block: Block, text: string) {
    if (!this.canInsertAfter(block)) throw Error('请在可编辑的正文段落后添加新段落。');
    const added = paragraphs(text).map((b) => this.identify(b));
    if (!added.length) throw Error('请先输入新段落。');
    return this.push({
      structural: true,
      index: this.indices.get(block.id)! + 1,
      added,
      before: targetFor(block),
      after: targetFor(added[0]),
    });
  }
  // The private file stores final indices in document order. Rebuild the
  // structure once before replaying edits or resolving any text anchors.
  loadInsertions(items: Insertion[]) {
    const result: Block[] = [];
    let i = 0;
    for (const block of this.file.blocks) {
      result.push(block);
      while (items[i]?.index === result.length) {
        if (!this.canInsertAfter(block) || typeof items[i].text !== 'string')
          throw Error('无法恢复新段落。');
        result.push(this.identify(makeParagraph('', items[i++].text)));
      }
    }
    if (i !== items.length) throw Error('新增段落位置无效。');
    this.blocks.length = 0;
    for (const b of result) this.blocks.push(b);
    this.reindex();
  }
  apply(target: Target, text: string) {
    const index = this.indices.get(target.block.id);
    if (index == null) throw new Error('找不到原文，请重新选择。');
    const before = this.blocks[index];
    const after = applyCandidate(before, target, text, this.original(before));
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
    if (index == null || this.blocks[index] !== block) throw Error('本段已变化，请重新查看改动。');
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
    this.past.push(change);
    if (this.past.length > 100) this.past.shift();
    this.future = [];
    return this.perform(change);
  }
  private perform(change: Change, reverse = false) {
    const { index, structural } = change;
    const before = reverse ? change.after : change.before;
    const after = reverse ? change.before : change.after;
    if (structural) {
      const added = (reverse ? change.removed : change.added) ?? [];
      const removed = (reverse ? change.added : change.removed) ?? [];
      this.blocks.splice(index, removed.length, ...added);
      for (const b of removed) this.detached.set(b.id, after.block.id);
      for (const b of added) this.detached.delete(b.id);
      this.reindex();
    } else {
      this.blocks[index] = after.block;
    }
    this.lastEdit = { before, after, structural };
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
    this.past.push(change);
    return this.perform(change);
  }
  export(tracked = false) {
    return this.file.export(this.blocks, tracked);
  }
}
