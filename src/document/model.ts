export type Span = { start: number; end: number };
export interface Guard extends Span {
  label: string;
  type: 'cite' | 'math' | 'object' | 'command' | 'comment' | 'revision';
  formula?: string;
  picture?: { mime: string; bytes: Uint8Array };
}

export interface Block {
  id: string;
  kind: 'title' | 'heading' | 'subheading' | 'prose' | 'caption' | 'cell' | 'subtitle';
  text: string;
  guards: Guard[];
  readonly?: string;
  latex?: boolean;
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

export function applyCandidate(block: Block, target: Target, candidate: string): Block {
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
  return { ...block, text, guards };
}

export type Edit = { before: Target; after: Target };
type Change = Edit & { index: number };

export function sameTarget(a?: Target, b?: Target) {
  return !!(a && b && a.block === b.block && a.start === b.start && a.end === b.end);
}

// Translate only ranges known to be unaffected. A stale suggestion must never
// follow an identical phrase elsewhere in the paragraph.
export function translate(target: Target, { before, after }: Edit) {
  if (target.block !== before.block) return target;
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
  private past: Change[] = [];
  private future: Change[] = [];
  private saved: Block[];
  lastEdit?: Edit;

  constructor(file: DocumentFile) {
    this.file = file;
    this.blocks = file.blocks.slice();
    this.saved = this.blocks.slice();
    this.blocks.forEach((b, index) => this.indices.set(b.id, index));
  }
  get dirty() {
    return this.blocks.some((b, i) => b.text !== this.saved[i].text);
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
    return this.blocks[this.indices.get(id) ?? -1];
  }
  apply(target: Target, text: string) {
    const index = this.indices.get(target.block.id);
    if (index == null) throw new Error('找不到原文，请重新选择。');
    const before = this.blocks[index];
    const after = applyCandidate(before, target, text);
    if (before.text === after.text) {
      this.lastEdit = undefined;
      return before;
    }
    return this.record(
      index,
      target,
      targetFor(after, target.start, target.end + after.text.length - before.text.length),
    );
  }
  restore(block: Block) {
    const index = this.indices.get(block.id);
    if (index == null || this.blocks[index] !== block) throw Error('本段已变化，请重新查看改动。');
    const original = this.file.blocks[index];
    if (original.text === block.text) {
      this.lastEdit = undefined;
      return block;
    }
    return this.record(index, targetFor(block), targetFor(original));
  }
  private record(index: number, before: Target, after: Target) {
    const change = { index, before, after };
    this.past.push(change);
    if (this.past.length > 100) this.past.shift();
    this.future = [];
    this.lastEdit = change;
    return (this.blocks[index] = after.block);
  }
  undo() {
    const change = this.past.pop();
    if (!change) return;
    this.future.push(change);
    this.lastEdit = { before: change.after, after: change.before };
    return (this.blocks[change.index] = change.before.block);
  }
  redo() {
    const change = this.future.pop();
    if (!change) return;
    this.past.push(change);
    this.lastEdit = change;
    return (this.blocks[change.index] = change.after.block);
  }
  export(tracked = false) {
    return this.file.export(this.blocks, tracked);
  }
}
