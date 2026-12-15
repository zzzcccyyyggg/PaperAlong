import { strToU8, unzipSync, zipSync } from 'fflate';
import type { SavedFormat } from '../document/format.ts';
import {
  MAX_FILE,
  Manuscript,
  checkBlockText,
  displayText,
  openable,
  sameTarget,
  targetFor,
  validOffset,
  type Block,
  type Insertion,
  type Target,
} from '../document/model.ts';
import { currentPassage, quotePassage } from '../document/passage.ts';
import { readTex } from '../document/tex.ts';
import { MAX_CLIPS, validateLibrary, type Reference } from './references.ts';
import { Discussions, type Mode, type Turn } from './discussions.ts';
import { WritingDrafts, type WritingDraft } from './drafts.ts';

export type Note = { id: string; quote: string; body: string; target: Target };
export type Place = { index: number; fraction: number };
export type Session = {
  book: Manuscript;
  notes: Note[];
  discussions: Discussions;
  drafts?: WritingDrafts;
  composition?: { index: number; value: string; offset?: number; relocated?: true };
  selection?: Target;
  place?: Place;
};
type Anchor = { index: number; quote: string } & (
  | { archived: true }
  | { archived: boolean; passage: { start: number; end: number; lastIndex: number } }
  | { archived: false; start: number; end: number }
);
// All positions refer to the final document except deleted source blocks.
// Old v4 readers ignore new fields on insertions, but reject unknown edits.
// Keep a required cell count here so they cannot flatten tables into prose.
type SavedEdit =
  | { index: number; before: string; after: string }
  | { originalIndex: number; before: string; after: null }
  | SavedFormat
  | { tableCells: number };
type SavedSession = {
  version: 1 | 2 | 3 | 4;
  insertions?: Insertion[];
  composition?: Session['composition'];
  autoSearch?: boolean;
  drafts?: (Omit<WritingDraft, 'target'> & { anchor: Anchor })[];
  rooms?: string[];
  activeRoom?: number;
  library?: Reference[];
  name: string;
  edits: SavedEdit[];
  notes: { anchor: Anchor; body: string }[];
  chats: {
    room?: number;
    anchor?: Anchor;
    history: Turn[];
    input: string;
    proposal: string;
    mode: Mode;
  }[];
  selection?: Anchor;
  place?: Place;
};

const MAX_META = 8 * 1024 * 1024;
const MAX_PACKAGE = MAX_FILE + MAX_META + 4096;
const invalid = '工作稿不完整或版本不兼容，请重新选择文件。';
function requireValid(value: unknown): asserts value {
  if (!value) throw Error(invalid);
}
const isText = (v: unknown, max: number) => typeof v === 'string' && v.length <= max;
const isMode = (m: string) => m === 'discuss' || m === 'revise';
const isIndex = (i: number, blocks: Block[]) => Number.isSafeInteger(i) && i >= 0 && i < blocks.length;
function validateComposition(
  { index, value, offset, relocated }: NonNullable<Session['composition']>,
  book: Manuscript,
) {
  requireValid(
    isIndex(index, book.blocks) &&
      book.canInsertAfter(book.blocks[index]) &&
      (relocated === undefined || (relocated === true && offset === undefined)) &&
      isText(value, 32000) &&
      value.length,
  );
  if (offset !== undefined) {
    const block = book.blocks[index];
    requireValid(validOffset(block, offset) && !targetFor(block, offset, offset).guards.length);
  }
}

export function isPackage(name: string) {
  return /\.paperalong$/i.test(name);
}
export function checkFile(name: string, size: number) {
  if (!isPackage(name)) return openable(name, size);
  if (size < 1 || size > MAX_PACKAGE) throw Error('工作稿为空或超过文件限制。');
}

async function readOriginal(name: string, data: Uint8Array) {
  openable(name, data.byteLength);
  const parser = /\.tex$/i.test(name) ? readTex : (await import('../document/word.ts')).readWord;
  return new Manuscript(parser(name, data));
}

export async function openSession(name: string, bytes: Uint8Array): Promise<Session> {
  checkFile(name, bytes.byteLength);
  const discussions = new Discussions();
  if (!isPackage(name))
    return {
      book: await readOriginal(name, bytes),
      notes: [],
      discussions,
      drafts: new WritingDrafts(),
    };
  try {
    // A workspace contains exactly two uncompressed entries with fixed names.
    // Do not expand arbitrary archives, or use archive paths as filesystem paths.
    const names = new Set<string>();
    const files = unzipSync(bytes, {
      filter: (entry) => {
        requireValid(
          !names.has(entry.name) && ['workspace.json', 'source.docx', 'source.tex'].includes(entry.name),
        );
        names.add(entry.name);
        requireValid(
          entry.compression === 0 &&
            entry.size === entry.originalSize &&
            entry.size <= (entry.name === 'workspace.json' ? MAX_META : MAX_FILE),
        );
        return true;
      },
    });
    requireValid(names.size === 2 && names.has('workspace.json'));
    const m: SavedSession = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(files['workspace.json']),
    );
    requireValid(
      (m.version === 1 || m.version === 2 || m.version === 3 || m.version === 4) &&
        isText(m.name, 512) &&
        !/[/\\\x00-\x1f]/u.test(m.name),
    );
    const source = /\.docx$/i.test(m.name) ? 'source.docx' : 'source.tex';
    requireValid(
      names.has(source) && Array.isArray(m.edits) && Array.isArray(m.notes) && Array.isArray(m.chats),
    );
    const book = await readOriginal(m.name, files[source]);
    const { blocks } = book;
    requireValid(m.insertions === undefined || (m.version === 4 && Array.isArray(m.insertions)));
    const removed = new Set<number>();
    const formats: SavedFormat[] = [];
    let tableCells = 0;
    for (const edit of m.edits) {
      if ('tableCells' in edit) {
        requireValid(
          m.version === 4 &&
            book.file.format === 'docx' &&
            !tableCells &&
            Number.isSafeInteger(edit.tableCells) &&
            edit.tableCells > 0 &&
            Object.keys(edit).length === 1,
        );
        tableCells = edit.tableCells;
        continue;
      }
      if ('format' in edit) {
        requireValid(
          m.version === 4 &&
            book.file.format === 'docx' &&
            'index' in edit &&
            Object.keys(edit).length === 2,
        );
        formats.push(edit);
        continue;
      }
      if (edit.after !== null) continue;
      const { originalIndex, before } = edit;
      requireValid(
        m.version === 4 &&
          !('index' in edit) &&
          isIndex(originalIndex, blocks) &&
          !removed.has(originalIndex) &&
          targetFor(blocks[originalIndex]).original === before,
      );
      removed.add(originalIndex);
    }
    requireValid((m.insertions?.filter((item) => item.cell !== undefined).length ?? 0) === tableCells);
    if (m.insertions || removed.size) book.loadInsertions(m.insertions ?? [], removed);
    const changed = new Set<number>();
    for (const edit of m.edits) {
      if ('tableCells' in edit || 'format' in edit || edit.after === null) continue;
      const { index, before, after } = edit;
      requireValid(
        isIndex(index, blocks) &&
          !('originalIndex' in edit) &&
          book.original(blocks[index]) &&
          !changed.has(index) &&
          typeof after === 'string',
      );
      changed.add(index);
      const t = targetFor(blocks[index]);
      requireValid(t.original === before);
      book.apply(t, after, m.version === 4);
    }
    // Offsets refer to the edited text, including shifts of protected fields.
    if (formats.length) book.loadFormats(formats);
    if (m.composition !== undefined) {
      requireValid(m.version === 4);
      validateComposition(m.composition, book);
    }
    // Reconstruct the saved state as a baseline. Replaying changes in file order
    // is not a chronological undo history.
    book.beginSession();
    function resolve(anchor: Anchor, chat = false): Target {
      requireValid(isIndex(anchor.index, blocks) && typeof anchor.quote === 'string');
      const block = blocks[anchor.index];
      if ('passage' in anchor) {
        // Earlier readers treat multi-paragraph chats as archived quotes.
        // Live notes, selection and drafts omit the single-block coordinates
        // so those readers cannot silently attach them to the first block.
        requireValid(
          m.version === 4 &&
            anchor.archived === chat &&
            anchor.passage &&
            !('start' in anchor) &&
            !('end' in anchor),
        );
        const { start, end, lastIndex } = anchor.passage;
        requireValid(isIndex(lastIndex, blocks) && lastIndex > anchor.index);
        const last = blocks[lastIndex];
        requireValid(
          validOffset(block, start) &&
            validOffset(last, end) &&
            targetFor(block, start).start === start &&
            targetFor(last, 0, end).end === end,
        );
        const target = quotePassage({
          first: block,
          start,
          last,
          end,
          blocks: blocks.slice(anchor.index, lastIndex + 1),
        });
        requireValid(target.original === anchor.quote);
        return target;
      }
      if (anchor.archived === true) {
        // Keep changed quotes readable, with a distinct block identity. Never
        // attach them to a live paragraph by a text search.
        return targetFor({ ...block, text: anchor.quote, guards: [], readonly: '原句已变。' });
      }
      const { start, end } = anchor;
      requireValid(
        anchor.archived === false &&
          Number.isSafeInteger(start) &&
          Number.isSafeInteger(end) &&
          start >= 0 &&
          start <= end &&
          end <= block.text.length,
      );
      const t = targetFor(block, start, end);
      requireValid(start === t.start && end === t.end && displayText(t) === anchor.quote);
      return t;
    }
    if (m.selection) requireValid(m.selection.archived === false);
    const selection = m.selection ? resolve(m.selection) : undefined;
    if (m.place)
      requireValid(
        isIndex(m.place.index, blocks) &&
          Number.isFinite(m.place.fraction) &&
          m.place.fraction >= 0 &&
          m.place.fraction <= 1,
      );
    const notes = m.notes.map(({ anchor, body }) => {
      requireValid(isText(body, 4000));
      const target = resolve(anchor);
      return { target, quote: anchor.quote, id: target.block.id, body };
    });
    requireValid(m.drafts === undefined || (m.version !== 1 && Array.isArray(m.drafts)));
    if (m.version === 3) requireValid(m.drafts?.length);
    const liveDrafts = new Set<string>();
    const drafts = new WritingDrafts(
      (m.drafts ?? []).map(({ anchor, value, start, end }) => {
        const target = resolve(anchor);
        if (!anchor.archived) {
          const key =
            'passage' in anchor
              ? [anchor.index, anchor.passage.start, anchor.passage.lastIndex, anchor.passage.end].join(
                  '/',
                )
              : [anchor.index, anchor.start, anchor.end].join('/');
          requireValid(!target.block.readonly && !liveDrafts.has(key));
          liveDrafts.add(key);
        } else {
          requireValid(!('start' in anchor) && !('end' in anchor));
        }
        return { target, value, start, end };
      }),
    );
    // v1 kept a separate history per selection. Never silently share one
    // passage's questions with another when resuming an old manuscript.
    const legacy = m.version === 1;
    let active = 0;
    if (!legacy) {
      requireValid(Array.isArray(m.rooms) && m.rooms.length && Number.isSafeInteger(m.activeRoom));
      active = m.activeRoom!;
      requireValid(active >= 0 && active < m.rooms.length && Array.isArray(m.library));
      validateLibrary(m.library);
      requireValid(new Set(m.library.map((r) => r.title)).size === m.library.length);
      discussions.library = m.library;
      requireValid(m.autoSearch === undefined || typeof m.autoSearch === 'boolean');
      // Older workspaces only allowed explicitly attached excerpts.
      discussions.autoSearch = m.autoSearch ?? !m.library.length;
      m.rooms.forEach((name, i) => {
        requireValid(isText(name, 64) && name.trim());
        if (!i) discussions.rename(discussions.current, name);
        else discussions.create(name);
      });
    }
    const orders = new Set<number>();
    const chats = m.chats.map((chat, i) => {
      if (legacy) {
        requireValid(chat.anchor);
        if (i) discussions.create('原对话 ' + (i + 1));
        else discussions.rename(discussions.current, '原对话 1');
      }
      return { ...chat, room: legacy ? i : chat.room };
    });
    for (const { anchor, history, input, proposal, mode, room } of chats.reverse()) {
      requireValid(Number.isSafeInteger(room) && discussions.rooms[room!]);
      const target = anchor ? resolve(anchor, true) : undefined;
      if (legacy && sameTarget(target, selection)) active = room!;
      requireValid(
        isText(input, 1500) && isText(proposal, 12000) && isMode(mode) && Array.isArray(history),
      );
      requireValid(target || (mode === 'discuss' && !proposal && anchor === undefined));
      const chat = discussions.rooms[room!];
      requireValid(!discussions.find(target, chat));
      let last = 0;
      const turns = history.map(({ question, answer, mode, order, sources }) => {
        requireValid(
          isText(question, 1500) &&
            isText(answer, 12000) &&
            isMode(mode) &&
            (target || mode === 'discuss'),
        );
        if (legacy) order = discussions.nextOrder();
        requireValid(
          order !== undefined &&
            Number.isSafeInteger(order) &&
            order > last &&
            order < Number.MAX_SAFE_INTEGER / 2 &&
            !orders.has(order),
        );
        orders.add(order);
        last = order;
        requireValid(
          sources === undefined ||
            (Array.isArray(sources) &&
              sources.length <= MAX_CLIPS &&
              sources.every((s) => isText(s, 290))),
        );
        return { question, answer, mode, order, sources };
      });
      discussions.open(target, false, chat).update({
        history: turns,
        input,
        proposal,
        mode: !target || target.block.readonly ? 'discuss' : mode,
      });
    }
    discussions.select(discussions.rooms[active]);
    return { book, discussions, notes, drafts, selection, composition: m.composition, place: m.place };
  } catch {
    throw Error(invalid);
  }
}

export function saveSession({
  book,
  notes,
  discussions,
  drafts,
  selection,
  composition,
  place,
}: Session): Uint8Array {
  if (composition !== undefined) validateComposition(composition, book);
  const indices = new Map(book.blocks.map((b, i) => [b.id, i]));
  function anchor(t: Target, chat = false): Anchor {
    const index = indices.get(book.get(t.block.id).id)!;
    const quote = displayText(t);
    if (t.passage && currentPassage(book.blocks, t.passage)) {
      const { start, end, last } = t.passage;
      return { index, quote, archived: chat, passage: { start, end, lastIndex: indices.get(last.id)! } };
    }
    return book.blocks[index] === t.block
      ? { index, quote, archived: false, start: t.start, end: t.end }
      : { index, quote, archived: true };
  }
  const { file } = book;
  const insertions: Insertion[] = [];
  const edits: SavedEdit[] = [];
  let tableCells = 0;
  book.blocks.forEach((b, index) => {
    if (b.format) edits.push({ index, format: b.format });
    const original = book.original(b);
    if (!original) {
      if (b.cell) tableCells++;
      insertions.push({ index, text: b.text, cell: b.cell });
      return;
    }
    if (b.text === original.text) return;
    const before = targetFor(original).original,
      after = targetFor(b).original;
    if (checkBlockText(targetFor(original), after, true))
      throw Error('文字过长或含有无法重新导入的特殊标记，请先导出普通副本。');
    edits.push({ index, before, after });
  });
  if (tableCells) edits.push({ tableCells });
  file.blocks.forEach((block, originalIndex) => {
    if (!indices.has(block.id))
      edits.push({ originalIndex, before: targetFor(block).original, after: null });
  });
  const selected = selection ? anchor(selection) : undefined;
  const data: SavedSession = {
    // Use the oldest compatible format. An older client must never
    // silently drop inserted text, in-progress writing or citation metadata.
    version:
      insertions.length ||
      edits.some((edit) => !('after' in edit) || !edit.after?.trim()) ||
      composition ||
      (selected && 'passage' in selected) ||
      notes.some((note) => note.target.passage) ||
      drafts?.items.some((draft) => draft.target.passage) ||
      discussions.library.some((r) => r.citations?.length) ||
      discussions.records.some((r) => r.target?.passage)
        ? 4
        : drafts?.items.length
          ? 3
          : 2,
    insertions: insertions.length ? insertions : undefined,
    composition,
    autoSearch:
      discussions.library.length || !discussions.autoSearch ? discussions.autoSearch : undefined,
    drafts: drafts?.items.length
      ? drafts.items.map(({ target, value, start, end }) => ({
          anchor: anchor(target),
          value,
          start,
          end,
        }))
      : undefined,
    rooms: discussions.rooms.map((r) => r.name),
    activeRoom: discussions.rooms.indexOf(discussions.current),
    library: discussions.library,
    name: file.name.replace(/[/\\\x00-\x1f]/gu, '_'),
    edits,
    place:
      place && place.index >= book.blocks.length
        ? { index: book.blocks.length - 1, fraction: 0 }
        : place,
    selection: selected?.archived ? undefined : selected,
    notes: notes.map((n) => ({ anchor: anchor(n.target), body: n.body })),
    chats: discussions.records.map((entry) => {
      const t = entry.target;
      const { history, mode, input, proposal, isExample } = entry.data;
      return {
        room: discussions.rooms.indexOf(entry.room),
        anchor: t ? anchor(t, true) : undefined,
        history,
        mode,
        input,
        proposal: isExample ? '' : proposal,
      };
    }),
  };
  const manifest = strToU8(JSON.stringify(data));
  if (manifest.length > MAX_META)
    throw Error('文献、草稿和对话等工作记录超过 8 MB。请先导出普通副本，精简工作记录后重试。');
  return zipSync(
    { 'workspace.json': manifest, ['source.' + file.format]: file.export(file.blocks, false) },
    { level: 0 },
  );
}
