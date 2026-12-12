import {
  TreeDocumentStore,
  openHeadlessDocument,
  paragraphOffsetIndex,
  paragraphTextOf,
  projectOmmlAtom,
  storyParagraphs,
  writeOoxmlPackage,
  readOoxmlPart,
  replaceChildren,
  withPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlParagraphNode,
  type OoxmlPart,
  type EquationExpression,
  type OoxmlPackage,
  resolveInternalTarget,
  resolveContentTypeOf,
} from '@docx-editor.dev/core/store';
import { diffChars } from 'diff';
import { openable, type Block, type DocumentFile, type Guard, type Span } from './model.ts';

const elements = (node: OoxmlNode): OoxmlElement[] =>
  node.kind === 'textValue'
    ? []
    : (node.children.filter((n: OoxmlNode) => n.kind !== 'textValue') as OoxmlElement[]);
const child = (node: OoxmlNode, name: string) => elements(node).find((n) => n.localName === name);
const attr = (node?: OoxmlElement, key = 'val') =>
  node?.attributes.find((a) => a.localName === key)?.value;
const content = (n: OoxmlNode): string =>
  n.kind === 'textValue' ? n.value : n.children.map(content).join('');
function* descendants(root: OoxmlNode): Generator<OoxmlElement> {
  for (const n of elements(root)) {
    yield n;
    yield* descendants(n);
  }
}

function linear(expr: EquationExpression): string {
  switch (expr.kind) {
    case 'text':
      return expr.value.replace(/[{}\\$%&#_^~]/gu, '\\$&');
    case 'row':
      return expr.items.map(linear).join('');
    case 'fraction':
      return '\\frac{' + linear(expr.numerator) + '}{' + linear(expr.denominator) + '}';
    default:
      throw new Error('complex math');
  }
}

function kindOf(p: OoxmlParagraphNode, text: string): Block['kind'] {
  const pr = child(p, 'pPr');
  const style = (pr && attr(child(pr, 'pStyle'))) || '';
  if (/^(title|标题)$/i.test(style)) return 'title';
  if (/^(subtitle|副标题)$/i.test(style)) return 'subtitle';
  if (/^(caption|题注)$/i.test(style)) return 'caption';
  const level = pr && attr(child(pr, 'outlineLvl'));
  if (
    level === '0' ||
    /^(heading\s?1|标题\s?1|1)$/i.test(style) ||
    (text.length < 52 &&
      /^(摘\s*要|参考文献|致谢|abstract|第[一二三四五六七八九十\d]+章|\d{1,2}[ .、]\s*[^\d])/i.test(
        text,
      ))
  )
    return 'heading';
  if (/^(heading|标题)\s?[2-6]$/i.test(style) || /[1-5]/.test(level ?? '')) return 'subheading';
  return 'prose';
}

const readOnly = '这段含复杂结构，可选文讨论，请在 Word 中调整原件。';

type Pictures = Map<string, NonNullable<Guard['picture']>>;

function picturesIn(pkg: OoxmlPackage): Pictures {
  const pictures: Pictures = new Map();
  for (const rel of pkg.relationships.get(pkg.mainDocumentPart) ?? []) {
    if (rel.targetMode !== 'Internal' || !rel.type.endsWith('/image')) continue;
    const target = resolveInternalTarget(rel.ownerPart, rel.rawTarget);
    if (!target.ok) continue;
    const bytes = pkg.partBytes.get(target.partName);
    const mime = resolveContentTypeOf(pkg, target.partName);
    if (bytes && mime && /^image\/(png|jpe?g|gif|webp)$/i.test(mime))
      pictures.set(rel.id, { bytes, mime });
  }
  return pictures;
}

type WordBlock = Block & { beforeRevisions?: string };

// The engine counts deletions as characters. Readers want the latest wording.
// Keep the unaccepted wording for checking that native Word revisions are reversible.
function excluding(text: string, spans: Span[], end = text.length) {
  let at = 0,
    result = '';
  for (const span of spans) {
    if (span.start >= end) break;
    if (span.start > at) result += text.slice(at, span.start);
    at = Math.max(at, span.end);
  }
  return result + text.slice(at, end);
}

function project(
  p: OoxmlParagraphNode,
  part: OoxmlPart,
  comments: Set<string>,
  fields: { depth: number },
  pictures: Pictures,
): WordBlock {
  const text = paragraphTextOf(part, p.id) ?? '';
  const index = paragraphOffsetIndex(p);
  const block: WordBlock = { id: p.id, text, kind: kindOf(p, text.trim()), guards: [] };
  const deleted: Span[] = [],
    inserted: Span[] = [];
  const candidates: Guard[] = [];
  const nodes = new Map<string, OoxmlElement>();
  const open = new Map([...comments].map((id) => [id, 0]));
  const fieldDepthBefore = fields.depth;
  const atomic = new Set(index.segments.flatMap((s) => s.removeNodeIds ?? []));
  for (const node of descendants(p)) {
    nodes.set(node.id, node);
    const span = index.spanOf(node);
    const n = node.localName;
    if (n === 'fldChar') {
      const mode = attr(node, 'fldCharType');
      if (mode === 'begin') fields.depth++;
      if (mode === 'end') fields.depth = Math.max(0, fields.depth - 1);
      if (!atomic.has(node.id)) block.readonly = readOnly;
    }
    if (n === 'commentRangeStart' || n === 'commentRangeEnd') {
      const key = attr(node, 'id') ?? '';
      if (!span) block.readonly = readOnly;
      if (n === 'commentRangeStart') {
        comments.add(key);
        open.set(key, span?.start ?? 0);
      } else {
        const start = open.get(key) ?? 0;
        const end = span?.start ?? text.length;
        if (end > start) candidates.push({ start, end, type: 'comment', label: text.slice(start, end) });
        else block.readonly = readOnly;
        open.delete(key);
        comments.delete(key);
      }
    }
    if (['ins', 'del', 'moveFrom', 'moveTo'].includes(n)) {
      block.readonly = '正文显示修订后的文字。原有修订已保留，本段仅供讨论。';
      if (span && span.end > span.start)
        (n === 'del' || n === 'moveFrom' ? deleted : inserted).push(span);
    }
    if (n === 'sdt' || (n === 'fldSimple' && !atomic.has(node.id))) block.readonly = readOnly;
    if (n === 'hyperlink' && span)
      candidates.push({ ...span, type: 'cite', label: text.slice(span.start, span.end) });
  }
  if (fieldDepthBefore || fields.depth) block.readonly = readOnly;
  for (const start of open.values())
    if (start < text.length) {
      candidates.push({ start, end: text.length, type: 'comment', label: text.slice(start) });
    }
  for (const s of index.segments) {
    if (s.node.kind === 'textValue') continue;
    const g: Guard = { start: s.start, end: s.end, type: 'object', label: '〔对象〕' };
    if (s.node.localName === 'fldChar' || s.node.localName === 'fldSimple') {
      const cached = (s.removeNodeIds ?? [])
        .map((id) => nodes.get(id))
        .filter((n) => n?.localName === 't');
      g.label = cached.map((n) => content(n!)).join('') || '〔域〕';
      g.type = 'cite';
    } else if (s.node.localName === 'oMath' || s.node.localName === 'oMathPara') {
      const math = projectOmmlAtom(s.node);
      g.label = '〔公式〕';
      g.type = 'math';
      if (math) {
        try {
          g.formula = linear(math.expression);
        } catch {
          /* inspect in original layout */
        }
      }
    } else if (s.node.localName === 'tab') g.label = '　';
    else if (s.node.localName === 'br') g.label = '\n';
    else if (s.node.localName === 'drawing' || s.node.localName === 'pict') {
      const image = Array.from(descendants(s.node)).find(
        (n) => n.localName === 'blip' || n.localName === 'imagedata',
      );
      const id = attr(image, image?.localName === 'blip' ? 'embed' : 'id');
      if (id) g.picture = pictures.get(id);
      g.label = g.picture ? '〔插图〕' : '〔插图 · 查看版式〕';
    } else if (s.node.localName === 'footnoteReference') g.label = '〔脚注〕';
    candidates.push(g);
  }
  for (const g of candidates.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (g.end <= g.start) continue;
    if (block.guards.length && g.start < block.guards.at(-1)!.end) {
      block.readonly = readOnly;
      continue;
    }
    block.guards.push(g);
  }
  if (index.length !== text.length) block.readonly = readOnly;
  if (deleted.length || inserted.length) {
    block.beforeRevisions = excluding(text, inserted);
    block.text = excluding(text, deleted);
    block.guards = block.guards
      .map((g) => {
        const start = excluding(text, deleted, g.start).length;
        const end = excluding(text, deleted, g.end).length;
        const label = g.type === 'comment' ? block.text.slice(start, end) : g.label;
        return { ...g, start, end, label };
      })
      .filter((g) => g.end > g.start);
  }
  return block;
}

function readBody(part: OoxmlPart, protectedDoc: boolean, pictures: Pictures) {
  const body = child(part.root, 'body');
  if (!body) throw new Error('文件缺少 Word 正文。');
  const comments = new Set<string>(),
    fields = { depth: 0 };
  const blocks: WordBlock[] = [];
  let table = 0;
  function add(p: OoxmlParagraphNode, cell?: Block['cell'], nested = false) {
    const b = project(p, part, comments, fields, pictures);
    if (protectedDoc || nested) b.readonly = readOnly;
    if (comments.size) b.noInsert = true;
    if (cell) {
      b.cell = cell;
      b.kind = 'cell';
    }
    if (cell || b.text.trim() || b.beforeRevisions?.trim()) blocks.push(b);
  }
  for (const item of elements(body)) {
    if (item.kind === 'paragraph') add(item);
    else if (item.localName === 'tbl') {
      table++;
      elements(item)
        .filter((r) => r.localName === 'tr')
        .forEach((r, row) => {
          elements(r)
            .filter((c) => c.localName === 'tc')
            .forEach((c, col) => {
              for (const p of storyParagraphs(c))
                if (p.kind === 'paragraph') add(p, { table, row, col });
            });
        });
    } else if (item.localName === 'sdt') {
      for (const p of descendants(item)) if (p.kind === 'paragraph') add(p, undefined, true);
    }
  }
  if (!blocks.length) throw new Error('未找到可阅读的正文，请选择含文字的 Word 文件。');
  return blocks;
}

type Patch = { start: number; end: number; text: string };

// Diff the editable gaps independently. A repeated string on the other side of
// a field must never be mistaken for the text at the current cursor.
function patches(before: Block, after: Block): Patch[] {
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
      const pieces = diffChars(from, to, { maxEditLength: 1800 });
      if (!pieces) changes.push({ start: a, end: a + from.length, text: to });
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
            patch = { start: cursor, end: cursor, text: '' };
            changes.push(patch);
          }
          if (c.removed) {
            cursor += c.value.length;
            patch.end = cursor;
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
  return changes.reverse();
}

// Exclude unmodified data from the model and verify protected content after serialization.
function protectedContent(part: OoxmlPart) {
  const locked = new Set([
    'instrText',
    'fldChar',
    'commentRangeStart',
    'commentRangeEnd',
    'commentReference',
    'oMath',
    'drawing',
    'object',
    'sectPr',
    'bookmarkStart',
    'bookmarkEnd',
  ]);
  const values: string[] = [];
  for (const n of descendants(part.root)) {
    if (locked.has(n.localName))
      values.push([n.localName, attr(n, 'id'), attr(n, 'fldCharType'), content(n)].join('|'));
  }
  return values;
}

export async function createWord(name: string, paragraphs: string[]): Promise<DocumentFile> {
  const { blankDocumentBytes } = await import('@docx-editor.dev/core/automation');
  const template = openHeadlessDocument(blankDocumentBytes());
  if (!template.ok) throw Error('无法打开空白 Word 模板。');
  const store = new TreeDocumentStore(template.view.currentPackage());
  const body = () => child(store.part.root, 'body')!;
  const created = store.transact((ctx) => {
    ctx.apply({ op: 'replaceStoryBlocks', storyRootId: body().id, paragraphs });
  });
  if (!created.ok) throw Error('无法创建 Word 文稿。');
  const title = store.transact((ctx) => {
    ctx.apply({
      op: 'setParagraphProperties',
      paragraphId: body().children[0].id,
      properties: [{ localName: 'pStyle', attributes: { val: 'Title' } }],
    });
  });
  if (!title.ok) throw Error('无法设置 Word 标题。');
  const file = readWord(name, writeOoxmlPackage(store.package));
  if (file.blocks.length !== paragraphs.length || file.blocks.some((b, i) => b.text !== paragraphs[i]))
    throw Error('新建文稿未通过正文检查。');
  return file;
}

// Create fresh body paragraphs instead of cloning a section break, title style,
// field or comment from the anchor. The generated XML has no user input.
// Let the editor allocate native revision IDs for both text and paragraph marks.
function addParagraphs(
  pkg: OoxmlPackage,
  current: Block[],
  originals: Map<string, WordBlock>,
  revision?: { author: string; date: string },
) {
  const part = pkg.parts.get(pkg.mainDocumentPart)!;
  const body = child(part.root, 'body')!;
  const count = current.length - originals.size;
  const empty = readOoxmlPart(
    '<w:body xmlns:w="' +
      WML_NAMESPACE_URI +
      '">' +
      ('<w:p xmlns:w="' + WML_NAMESPACE_URI + '"/>').repeat(count) +
      '</w:body>',
    { name: '/paperalong-insert.xml', contentType: part.contentType },
  );
  if (!empty.ok) throw Error('无法创建新段落。');
  const children: OoxmlNode[] = [];
  const inserts: { mark: string; paragraphId: string; text: string; restoreStyle?: string }[] = [];
  const positions = new Map(current.map((block, i) => [block.id, i]));
  for (const [position, item] of body.children.entries()) {
    children.push(item);
    const index = positions.get(item.id);
    if (index === undefined) continue;
    // Rejecting a break merges into the paragraph on its right. Preserve
    // custom styles and sections by leaving those original marks alone.
    const props = child(item, 'pPr');
    const styled = props && elements(props).length > 0;
    // At the end, tracking the final mark alone would leave an empty line
    // after rejection. Carry the original paragraph style on the new last
    // mark as a tracked change, keeping the inserted prose in Normal.
    const tailStyle =
      revision &&
      styled &&
      elements(props).length === 1 &&
      body.children[position + 1]?.kind !== 'paragraph'
        ? attr(child(props, 'pStyle'))
        : undefined;
    let previous = item.id;
    for (let j = index + 1; j < current.length && !originals.has(current[j].id); j++) {
      const node = empty.part.root.children[inserts.length];
      children.push(node);
      const last = !current[j + 1] || originals.has(current[j + 1].id);
      inserts.push({
        mark: styled && !tailStyle ? node.id : previous,
        paragraphId: node.id,
        text: current[j].text,
        restoreStyle: last ? tailStyle : undefined,
      });
      previous = node.id;
    }
  }
  if (inserts.length !== count) throw Error('新增段落的原文位置已变化。');
  const result = replaceChildren(part, body.id, children);
  if (!result.ok) throw Error('无法安全写入新段落。');
  const store = new TreeDocumentStore(withPart(pkg, result.part));
  const written = store.transact((ctx) => {
    for (const { mark, paragraphId, text, restoreStyle } of inserts) {
      if (revision && restoreStyle && restoreStyle !== 'Normal') {
        for (const val of [restoreStyle, 'Normal']) {
          if (
            !ctx.apply({
              op: 'setParagraphProperties',
              paragraphId,
              properties: [{ localName: 'pStyle', attributes: { val } }],
              revision: val === 'Normal' ? revision : undefined,
            })
          )
            return;
        }
      }
      if (
        revision &&
        !ctx.apply({ op: 'setParagraphMarkRevision', paragraphId: mark, kind: 'ins', revision })
      )
        return;
      if (!ctx.apply({ op: 'insertText', paragraphId, offset: 0, text, revision })) return;
    }
  });
  if (!written.ok) throw Error('无法写入新段落，请检查正文。');
  return store.package;
}

export function readWord(name: string, bytes: Uint8Array): DocumentFile {
  openable(name, bytes.length);
  const opened = openHeadlessDocument(bytes);
  if (!opened.ok) throw new Error('无法打开该 DOCX。请检查文件是否加密、损坏或包含不支持的结构。');
  const pkg = opened.view.currentPackage();
  if ([...pkg.partBytes.keys()].some((k) => /vbaProject\.bin|^\/_xmlsignatures\//i.test(k))) {
    throw new Error('暂不支持包含宏或数字签名的文档。');
  }
  const part = opened.view.part();
  const settings = pkg.parts.get('/word/settings.xml');
  const locked =
    !!settings &&
    [...descendants(settings.root)].some(
      (n) =>
        n.localName === 'documentProtection' &&
        !['off', 'false', '0'].includes(attr(n, 'enforcement') ?? ''),
    );
  const blocks = readBody(part, locked, picturesIn(pkg));
  const originals = new Map(blocks.map((b) => [b.id, b]));
  return {
    format: 'docx',
    name,
    blocks,
    export(current, tracked) {
      const modified = current.filter(
        (b) => originals.has(b.id) && b.text !== originals.get(b.id)!.text,
      );
      const inserted = current.length > blocks.length;
      if (!modified.length && !inserted) return bytes;
      const store = new TreeDocumentStore(pkg);
      const revision = tracked ? { author: 'PaperAlong', date: new Date().toISOString() } : undefined;
      for (const block of modified) {
        const changes = patches(originals.get(block.id)!, block);
        const result = store.transact((ctx) => {
          for (const { start, end, text } of changes) {
            if (
              end > start &&
              !ctx.apply({ op: 'deleteText', paragraphId: block.id, start, end, revision })
            )
              return;
            if (
              text &&
              !ctx.apply({
                op: 'insertText',
                paragraphId: block.id,
                offset: tracked ? end : start,
                text,
                revision,
              })
            )
              return;
          }
        });
        if (!result.ok || (!tracked && paragraphTextOf(store.part, block.id) !== block.text)) {
          throw new Error('无法安全写回这段文字，请撤销这次修改并缩小选区。');
        }
      }
      const output = writeOoxmlPackage(
        inserted ? addParagraphs(store.package, current, originals, revision) : store.package,
      );
      const reopened = openHeadlessDocument(output);
      if (
        !reopened.ok ||
        JSON.stringify(protectedContent(part)) !== JSON.stringify(protectedContent(reopened.view.part()))
      ) {
        throw new Error('原稿的特殊对象未通过检查，已停止导出。请撤销修改后重试。');
      }
      const savedParts = reopened.view.currentPackage().partBytes;
      for (const [name, original] of pkg.partBytes) {
        if (!name.includes('/media/')) continue;
        const saved = savedParts.get(name);
        if (!saved || saved.length !== original.length || !saved.every((v, i) => v === original[i]))
          throw new Error('文档媒体发生变化，已停止导出。');
      }
      const check = readBody(reopened.view.part(), locked, picturesIn(reopened.view.currentPackage()));
      const invalid =
        check.length !== current.length ||
        check.some((b, i) => {
          const after = current[i],
            before = originals.get(after.id);
          if (b.text !== after.text || b.guards.length !== after.guards.length) return true;
          if (
            b.guards.some(
              (g, j) =>
                g.label !== after.guards[j].label ||
                g.start !== after.guards[j].start ||
                g.end !== after.guards[j].end,
            )
          )
            return true;
          if (!before) return b.beforeRevisions !== (tracked ? '' : undefined);
          if (after.text === before.text) return b.beforeRevisions !== before.beforeRevisions;
          return tracked ? b.beforeRevisions !== before.text : b.beforeRevisions !== undefined;
        });
      if (invalid) throw new Error('重新打开时正文、修订或保护内容不一致，已停止导出。');
      return output;
    },
  };
}
