import './characters.ts';
import {
  ACCEPTED_RUN_PROPERTIES,
  TreeDocumentStore,
  authoredProperties,
  propertyContainer,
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
import { buildStyleCascadeTable, type StyleCascadeTable } from '@docx-editor.dev/core/layout';
import { projectStyles, defaultBodyStyle } from './wordStyles.ts';
import { readWordLayout } from './wordLayout.ts';
import { checkedFormat } from './format.ts';
import { applyWordFormatting } from './wordFormatting.ts';
import { isNewCell, writeWordTables } from './wordTables.ts';
import { patches, readOnly } from './wordChanges.ts';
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

type WordBlock = Block & { beforeRevisions?: string; merged?: string[] };

// Older workspaces address only non-empty body paragraphs. Keep layout-only
// spacers out of that index, but retain intentional blanks from the editor.
// A namespace declaration adds no text, hidden runs or Word formatting.
const emptyParagraph = 'urn:paperalong:empty';
function preserveBlank(p: OoxmlNode, blank: boolean) {
  if (
    !blank ||
    p.kind !== 'paragraph' ||
    p.namespaceBindings.some((n) => n.namespaceUri === emptyParagraph)
  )
    return p;
  let prefix = 'paperalong';
  while (p.namespaceBindings.some((n) => n.prefix === prefix)) prefix += 'x';
  return { ...p, namespaceBindings: [...p.namespaceBindings, { prefix, namespaceUri: emptyParagraph }] };
}

// Only discard whole paragraphs made exclusively of normal runs. Anchors
// and section breaks can have zero text length, so guards alone do not suffice.
function removableParagraph(p: OoxmlParagraphNode) {
  return elements(p).every((n) =>
    n.kind === 'paragraphProperties'
      ? !elements(n).some((c) =>
          ['sectPr', 'numPr', 'pageBreakBefore', 'pPrChange'].includes(c.localName),
        )
      : n.kind === 'run' && elements(n).every((c) => c.localName === 't' || c.localName === 'rPr'),
  );
}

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
  cascade: StyleCascadeTable,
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
      block.readonly = '正文显示修订后的文字。原有修订已保留，这里仅供讨论。';
      if (span && span.end > span.start) {
        // A nested revision can cover a range already hidden by its parent.
        // Keep each list disjoint so the offset projection counts it once.
        const spans = n === 'del' || n === 'moveFrom' ? deleted : inserted;
        const last = spans.at(-1);
        if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
        else spans.push({ ...span });
      }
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
      const drawing = Array.from(descendants(s.node));
      const image = drawing.find((n) => n.localName === 'blip' || n.localName === 'imagedata');
      const id = attr(image, image?.localName === 'blip' ? 'embed' : 'id');
      const asset = id && pictures.get(id);
      if (asset) {
        // The same image may appear at different sizes. Extents are per
        // occurrence, in English Metric Units (12,700 per point).
        const extent = drawing.find((n) => n.localName === 'extent');
        const width = Number(attr(extent, 'cx')) / 12700;
        const height = Number(attr(extent, 'cy')) / 12700;
        g.picture =
          width > 0 && width <= 1584 && height > 0 && height <= 1584
            ? { ...asset, widthPt: width, heightPt: height }
            : asset;
      }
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
  projectStyles(block, p, index, nodes, cascade, deleted);
  return block;
}

function readBody(
  part: OoxmlPart,
  protectedDoc: boolean,
  pkg: OoxmlPackage,
  cascade: StyleCascadeTable,
) {
  const pictures = picturesIn(pkg);
  const body = child(part.root, 'body');
  if (!body) throw new Error('文件缺少 Word 正文。');
  const comments = new Set<string>(),
    fields = { depth: 0 };
  const blocks: WordBlock[] = [];
  let firstEmpty: WordBlock | undefined;
  let table = 0;
  let previous: WordBlock | undefined;
  let merged = false;
  function add(p: OoxmlParagraphNode, cell?: Block['cell'], nested = false) {
    const b = project(p, part, comments, fields, pictures, cascade);
    if (protectedDoc || nested) b.readonly = readOnly;
    if (comments.size) b.noInsert = true;
    if (cell) {
      b.cell = cell;
      b.kind = 'cell';
    }
    const props = child(p, 'pPr');
    const mark = props && child(props, 'rPr');
    const removedBreak = !!mark && attr(child(mark, 'del'), 'author') === 'PaperAlong';
    if (merged && previous && !b.text && !cell && !nested) {
      // A tracked join strikes the previous paragraph mark and the entire
      // following text. Keep the deleted text for round-trip verification.
      (previous.merged ??= []).push(b.beforeRevisions ?? '');
      merged = removedBreak;
      return;
    }
    const blank = p.namespaceBindings.some((n) => n.namespaceUri === emptyParagraph);
    if (!cell && !b.text.trim() && !b.beforeRevisions?.trim() && !blank) {
      if (!nested && !b.readonly && !b.guards.length && !b.noInsert && removableParagraph(p))
        firstEmpty ??= b;
      previous = undefined;
      merged = false;
      return;
    }
    if (previous?.kind !== 'prose' || b.kind !== 'prose' || !removableParagraph(p))
      b.noMergeBefore = true;
    blocks.push(b);
    previous = !cell && !nested && !(props && child(props, 'sectPr')) ? b : undefined;
    merged = removedBreak;
  }
  for (const item of elements(body)) {
    if (item.kind === 'paragraph') {
      add(item);
      continue;
    }
    previous = undefined;
    merged = false;
    if (item.localName === 'tbl') {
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
  // A new, empty Word file still has a paragraph to type into. Limit this
  // fallback to otherwise empty documents to keep existing workspace indices.
  if (!blocks.length && firstEmpty) blocks.push(firstEmpty);
  if (!blocks.length) throw new Error('未找到可阅读的正文，请选择含文字的 Word 文件。');
  return blocks;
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
  let pkg = store.package;
  if (paragraphs.some((line) => !line.trim())) {
    const root = body();
    let i = 0;
    const marked = replaceChildren(
      store.part,
      root.id,
      root.children.map((node) =>
        node.kind === 'paragraph' ? preserveBlank(node, !paragraphs[i++].trim()) : node,
      ),
    );
    if (!marked.ok) throw Error('无法保留空行。');
    pkg = withPart(pkg, marked.part);
  }
  const file = readWord(name, writeOoxmlPackage(pkg));
  if (file.blocks.length !== paragraphs.length || file.blocks.some((b, i) => b.text !== paragraphs[i]))
    throw Error('新建文稿未通过正文检查。');
  return file;
}

// Copy only simple presentation properties into new prose. Never clone
// sections, list IDs, bookmarks, fields or revision/paragraph mark data.
const bodyProperties = new Set(['pStyle', 'jc', 'spacing', 'ind', 'contextualSpacing', 'shd', 'bidi']);
const runProperties = new Set(ACCEPTED_RUN_PROPERTIES);
function continuation(item: OoxmlNode, anchor: WordBlock) {
  if (anchor.kind !== 'prose' || item.kind !== 'paragraph') return;
  const props = propertyContainer(item, 'paragraphProperties', 'pPr');
  const paragraph = authoredProperties(props, bodyProperties);
  const sample =
    !anchor.guards.length && anchor.word?.runs.length === 1
      ? Array.from(descendants(item)).find((n) => n.kind === 'run')
      : undefined;
  const run = sample
    ? authoredProperties(propertyContainer(sample, 'runProperties', 'rPr'), runProperties)
    : [];
  const sameMark = !props || elements(props).every((n) => bodyProperties.has(n.localName));
  return { paragraph, run, sameMark };
}

// Create fresh body paragraphs instead of cloning a section break, title style,
// field or comment from the anchor. The generated XML has no user input.
// Let the editor allocate native revision IDs for both text and paragraph marks.
function writeParagraphs(
  pkg: OoxmlPackage,
  current: Block[],
  originals: Map<string, WordBlock>,
  removed: WordBlock[],
  ids: Map<string, string>,
  beforeTable: ReadonlySet<string>,
  revision?: { author: string; date: string },
) {
  const part = pkg.parts.get(pkg.mainDocumentPart)!;
  const body = child(part.root, 'body')!;
  const count = current.length - originals.size + removed.length;
  const deleted = new Set(removed.map((b) => b.id));
  const empty = readOoxmlPart(
    '<w:body xmlns:w="' +
      WML_NAMESPACE_URI +
      '">' +
      ('<w:p xmlns:w="' + WML_NAMESPACE_URI + '"/>').repeat(count) +
      '</w:body>',
    { name: '/paperalong-insert.xml', contentType: part.contentType },
  );
  if (!empty.ok) throw Error('无法在此处换行。');
  const children: OoxmlNode[] = [];
  const inserts: {
    mark?: string;
    paragraphId: string;
    text: string;
    restoreStyle?: string;
    style?: ReturnType<typeof continuation>;
  }[] = [];
  const positions = new Map(current.map((block, i) => [block.id, i]));
  let blank = false;
  // A join strikes the previous mark. Keep the struck source paragraphs
  // beside their predecessor, ahead of any prose written after a new table.
  const afterTable: OoxmlNode[] = [];
  for (const [position, item] of body.children.entries()) {
    if (deleted.has(item.id)) {
      // On acceptance Word keeps the last paragraph's mark. Carry the
      // empty-line indicator forward if the merged text is also empty.
      if (revision) children.push(preserveBlank(item, blank));
      continue;
    }
    if (afterTable.length) children.push(...afterTable.splice(0));
    const index = positions.get(item.id);
    blank = index !== undefined && !current[index].text.trim();
    children.push(preserveBlank(item, blank));
    if (index === undefined) continue;
    // Rejecting a break merges into the paragraph on its right. Preserve
    // custom styles and sections by leaving those original marks alone.
    if (!current[index + 1] || originals.has(current[index + 1].id)) continue;
    let end = index;
    while (current[end + 1] && !originals.has(current[end + 1].id) && !beforeTable.has(current[end].id))
      end++;
    const tableFollows = beforeTable.has(current[end].id);
    const props = child(item, 'pPr');
    const style = continuation(item, originals.get(item.id)!);
    const styled = !style?.sameMark && props && elements(props).length > 0;
    // At the end, tracking the final mark alone would leave an empty line
    // after rejection. Carry the original paragraph style on the new last
    // mark as a tracked change, keeping the inserted prose in Normal.
    const tailStyle =
      revision &&
      styled &&
      elements(props).length === 1 &&
      (tableFollows || body.children[position + 1]?.kind !== 'paragraph')
        ? attr(child(props, 'pStyle'))
        : undefined;
    let previous = item.id;
    for (let j = index + 1; j < current.length && !originals.has(current[j].id); j++) {
      const node = empty.part.root.children[inserts.length];
      ids.set(current[j].id, node.id);
      const isBlank = !current[j].text.trim();
      if (j > end) afterTable.push(preserveBlank(node, isBlank));
      else {
        blank = isBlank;
        children.push(preserveBlank(node, blank));
      }
      // Rejecting an inserted mark merges into the block on its right.
      // Never place it directly before a table: that would swallow cell text.
      let mark: string | undefined = previous;
      if (beforeTable.has(current[j - 1].id)) mark = undefined;
      else if (j <= end && styled && !tailStyle && !deleted.has(body.children[position + 1]?.id)) {
        if (!tableFollows) mark = node.id;
        else if (j === index + 1) mark = undefined;
      }
      inserts.push({
        mark,
        paragraphId: node.id,
        text: current[j].text,
        style,
        restoreStyle: j === end ? tailStyle : undefined,
      });
      previous = node.id;
    }
  }
  children.push(...afterTable);
  if (inserts.length !== count) throw Error('新增内容的位置已变化。');
  const result = replaceChildren(part, body.id, children);
  if (!result.ok) throw Error('无法安全写入新增内容。');
  const store = new TreeDocumentStore(withPart(pkg, result.part));
  const written = store.transact((ctx) => {
    for (const { mark, paragraphId, text, restoreStyle, style } of inserts) {
      if (
        style?.paragraph.length &&
        !ctx.apply({
          op: 'setParagraphProperties',
          paragraphId,
          properties: style.paragraph,
        })
      )
        return;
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
        mark &&
        !ctx.apply({ op: 'setParagraphMarkRevision', paragraphId: mark, kind: 'ins', revision })
      )
        return;
      if (text && !ctx.apply({ op: 'insertText', paragraphId, offset: 0, text, revision })) return;
      if (
        text &&
        style?.run.length &&
        !ctx.apply({
          op: 'setRunProperties',
          paragraphId,
          start: 0,
          end: text.length,
          properties: style.run,
        })
      )
        return;
    }
    if (revision)
      for (const { id: paragraphId, text } of removed) {
        if (text && !ctx.apply({ op: 'deleteText', paragraphId, start: 0, end: text.length, revision }))
          return;
        if (!ctx.apply({ op: 'proposeParagraphMerge', paragraphId, revision })) return;
      }
  });
  if (!written.ok) throw Error('无法写入新增内容，请检查正文。');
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
  const cascade = buildStyleCascadeTable(
    opened.view.stylesRoot(),
    opened.view.documentThemeFonts(),
    opened.view.settingsRoot(),
  );
  const blocks = readBody(part, locked, pkg, cascade);
  const originals = new Map(blocks.map((b) => [b.id, b]));
  const wordLayout = readWordLayout(pkg, part, blocks, cascade);
  return {
    format: 'docx',
    name,
    wordLayout,
    wordDefault: defaultBodyStyle(cascade),
    blocks,
    export(current, tracked) {
      const modified = current.filter(
        (b) => originals.has(b.id) && b.text !== originals.get(b.id)!.text,
      );
      const present = new Set(current.map((b) => b.id));
      const removed = blocks.filter((b) => !present.has(b.id));
      if (removed.some((b) => b.noMergeBefore || b.guards.length || b.cell || b.readonly || b.noInsert))
        throw Error('此处包含特殊的 Word 结构，无法安全合并。');
      const structural = removed.length || current.length !== blocks.length;
      if (!modified.length && !structural && !current.some((b) => b.format)) return bytes;
      for (const [i, b] of current.entries()) if (b.format) checkedFormat(b, current[i - 1], b.format);
      const store = new TreeDocumentStore(pkg);
      const revision = tracked ? { author: 'PaperAlong', date: new Date().toISOString() } : undefined;
      for (const block of modified) {
        const changes = patches(originals.get(block.id)!, block);
        const result = store.transact((ctx) => {
          // Insert while the original run still exists. Deleting it first
          // would give an entire replacement its unstyled neighbour's format.
          for (const { start, end, text, bias } of changes.reverse()) {
            if (
              text &&
              !ctx.apply({
                op: 'insertText',
                paragraphId: block.id,
                offset: start,
                text,
                bias,
                revision,
              })
            )
              return;
            if (
              end > start &&
              !ctx.apply({
                op: 'deleteText',
                paragraphId: block.id,
                start: start + text.length,
                end: end + text.length,
                revision,
              })
            )
              return;
          }
        });
        if (!result.ok || (!tracked && paragraphTextOf(store.part, block.id) !== block.text)) {
          throw new Error('无法安全写回所选文字，请撤销这次修改并缩小选区。');
        }
      }
      // New blocks have workspace IDs. Track their generated OOXML IDs
      // while inserting prose and tables, then format the final wording.
      const ids = new Map<string, string>();
      const beforeTable = new Set<string>();
      const prose = current.filter((b, i) => {
        if (!isNewCell(b)) return true;
        if (i && !current[i - 1].cell) beforeTable.add(current[i - 1].id);
        return false;
      });
      const body =
        removed.length || prose.length !== blocks.length || modified.some((b) => !b.text.trim())
          ? writeParagraphs(store.package, prose, originals, removed, ids, beforeTable, revision)
          : store.package;
      const tables = writeWordTables(body, current, ids, wordLayout);
      const output = writeOoxmlPackage(applyWordFormatting(tables, current, ids));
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
      const check = readBody(reopened.view.part(), locked, reopened.view.currentPackage(), cascade);
      const deletedText = blocks.flatMap((b) =>
        !present.has(b.id) && tracked ? [b.text] : (b.merged ?? []),
      );
      const invalid =
        check.length !== current.length ||
        JSON.stringify(check.flatMap((b) => b.merged ?? [])) !== JSON.stringify(deletedText) ||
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
          if (b.cell?.row !== after.cell?.row || b.cell?.col !== after.cell?.col) return true;
          if (!before)
            return b.beforeRevisions !== (tracked && after.text && !isNewCell(after) ? '' : undefined);
          if (after.text === before.text) return b.beforeRevisions !== before.beforeRevisions;
          return tracked ? b.beforeRevisions !== before.text : b.beforeRevisions !== undefined;
        });
      if (invalid) throw new Error('重新打开时正文、修订或保护内容不一致，已停止导出。');
      return output;
    },
  };
}
