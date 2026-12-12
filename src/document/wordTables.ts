import {
  createNodeIdAllocator,
  isElement,
  replaceChildren,
  withPart,
  WML_NAMESPACE_URI,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import type { Block } from './model.ts';
import { checkTables } from './format.ts';
import type { WordLayout } from './wordLayout.ts';

type Format = NonNullable<Block['format']>;
type Border = NonNullable<Format['tableBorder']>;
const kinds: Record<string, OoxmlElement['kind']> = {
  tbl: 'table',
  tblPr: 'tableProperties',
  tblGrid: 'tableGrid',
  tr: 'tableRow',
  tc: 'tableCell',
  p: 'paragraph',
};
const order: Record<string, string[]> = {
  tbl: ['tblPr', 'tblGrid', 'tr'],
  tc: ['tcPr', 'p', 'tbl'],
  tblPr: [
    'tblStyle',
    'tblpPr',
    'tblOverlap',
    'bidiVisual',
    'tblStyleRowBandSize',
    'tblStyleColBandSize',
    'tblW',
    'jc',
    'tblCellSpacing',
    'tblInd',
    'tblBorders',
    'shd',
    'tblLayout',
    'tblCellMar',
    'tblLook',
    'tblCaption',
    'tblDescription',
    'tblPrChange',
  ],
  tcPr: [
    'cnfStyle',
    'tcW',
    'gridSpan',
    'hMerge',
    'vMerge',
    'tcBorders',
    'shd',
    'noWrap',
    'tcMar',
    'textDirection',
    'tcFitText',
    'vAlign',
    'hideMark',
    'headers',
    'cellIns',
    'cellDel',
    'cellMerge',
    'tcPrChange',
  ],
};
function child(item: OoxmlElement | undefined, name: string) {
  const nodes: readonly OoxmlNode[] = item?.children ?? [];
  return nodes.find((n): n is OoxmlElement => isElement(n) && n.localName === name);
}
const attr = (node: OoxmlElement | undefined, key: string) =>
  node?.attributes.find((a) => a.localName === key)?.value;
const replace = (item: OoxmlElement, children: readonly OoxmlNode[]) =>
  ({ ...item, children }) as OoxmlElement;

// Replace only selected direct properties, leaving styles, grid spans,
// vertical merges, cell margins and unfamiliar extension nodes intact.
function set(item: OoxmlElement, values: OoxmlElement[]) {
  const keys = order[item.localName];
  const children: OoxmlNode[] = [...item.children];
  for (const prop of values) {
    const index = children.findIndex((n) => isElement(n) && n.localName === prop.localName);
    if (index >= 0) children[index] = prop;
    else {
      const after = children.findIndex(
        (n) => isElement(n) && keys.indexOf(n.localName) > keys.indexOf(prop.localName),
      );
      children.splice(after < 0 ? children.length : after, 0, prop);
    }
  }
  return replace(item, children);
}

function widthOf(value: number) {
  if (!(value > 0 && value <= 100)) throw Error('表格宽度无效。');
  return Math.round(value * 50);
}

export function isNewCell(block: Block) {
  return !!block.cell && block.cell.table < 0;
}

export function writeWordTables(
  pkg: OoxmlPackage,
  blocks: Block[],
  ids: Map<string, string>,
  layout: WordLayout,
) {
  checkTables(blocks);
  const newTables = new Map<string, Block[][][]>();
  const changes = new Map<number, Map<string, Format>>();
  let anchor: string | undefined;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b.cell) {
      anchor = ids.get(b.id) ?? b.id;
      continue;
    }
    const { table, row, col } = b.cell;
    if (!isNewCell(b)) {
      const style = b.format;
      if (style && (style.cellFill || style.tableBorder || style.tableWidth != null)) {
        const tableChanges = changes.get(table) ?? new Map<string, Format>();
        if (style.tableBorder || style.tableWidth != null) tableChanges.set('table', style);
        tableChanges.set(row + '/' + col, style);
        changes.set(table, tableChanges);
      }
      anchor = undefined;
      continue;
    }
    if (!anchor) throw Error('找不到新表格的插入位置。');
    const rows: Block[][] = [];
    for (; i < blocks.length && blocks[i].cell?.table === table; i++) {
      const { row } = blocks[i].cell!;
      (rows[row] ??= []).push(blocks[i]);
    }
    i--;
    const tables = newTables.get(anchor) ?? [];
    tables.push(rows);
    newTables.set(anchor, tables);
  }
  if (!newTables.size && !changes.size) return pkg;
  const part = pkg.parts.get(pkg.mainDocumentPart)!;
  const body = child(part.root, 'body');
  if (!body) throw Error('文件缺少 Word 正文。');
  const fresh = createNodeIdAllocator(part);
  const prefix = body.prefix ?? 'w';
  // No document text is interpolated into XML. Core handles insertion and
  // escaping of the new cell text just like text in existing paragraphs.
  function node(
    localName: string,
    fields: Record<string, string | number> = {},
    children: OoxmlElement[] = [],
  ): OoxmlElement {
    const namespaceUri = WML_NAMESPACE_URI;
    return {
      kind: kinds[localName] ?? 'generic',
      id: fresh(),
      prefix,
      localName,
      namespaceUri,
      namespaceBindings: [],
      children,
      attributes: Object.entries(fields).map(([name, value]) => ({
        kind: name === 'val' ? 'wmlVal' : 'genericExtension',
        prefix,
        namespaceUri,
        localName: name,
        value: String(value),
      })),
    } as OoxmlElement;
  }
  function borders(style: Border, row?: number, last?: number) {
    const edges = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((side) => {
      const top = side === 'top',
        bottom = side === 'bottom';
      const outside = (top && (row === undefined || !row)) || (bottom && row === last);
      const header = (row === 0 && bottom) || (row === 1 && top);
      const size = style === 'grid' ? 4 : style === 'three' ? (outside ? 12 : header ? 6 : 0) : 0;
      return node(side, size ? { val: 'single', sz: size, color: '000000' } : { val: 'nil' });
    });
    return node(row === undefined ? 'tblBorders' : 'tcBorders', {}, edges);
  }
  function fill(color: string) {
    if (!/^#[0-9a-f]{6}$/i.test(color)) throw Error('单元格颜色无效。');
    return node('shd', { val: 'clear', color: 'auto', fill: color.slice(1).toUpperCase() });
  }
  function table(rows: Block[][], available: number) {
    const format = rows[0][0].format;
    const width = widthOf(format?.tableWidth ?? 100);
    const style = format?.tableBorder ?? 'grid';
    const props = node('tblPr', {}, [
      node('tblW', { w: width, type: 'pct' }),
      borders(style),
      node('tblLayout', { type: 'fixed' }),
    ]);
    const twips = Math.max(1, Math.round((available * 20 * width) / 5000 / rows[0].length));
    const grid = node(
      'tblGrid',
      {},
      rows[0].map(() => node('gridCol', { w: twips })),
    );
    const xmlRows = rows.map((cells, r) =>
      node(
        'tr',
        {},
        cells.map((b) => {
          const p = node('p');
          ids.set(b.id, p.id);
          const format = [node('tcW', { w: twips, type: 'dxa' })];
          if (style === 'three') format.push(borders(style, r, rows.length - 1));
          if (b.format?.cellFill) format.push(fill(b.format.cellFill));
          return node('tc', {}, [node('tcPr', {}, format), p]);
        }),
      ),
    );
    return node('tbl', {}, [props, grid, ...xmlRows]);
  }
  function editTable(item: OoxmlElement, formats: Map<string, Format>, available: number) {
    const style = formats.get('table');
    const props: OoxmlElement[] = [];
    let scale = 1;
    function resize(item: OoxmlElement) {
      if (scale === 1 || !Number(attr(item, 'w'))) return item;
      return {
        ...item,
        attributes: item.attributes.map((a) =>
          a.localName !== 'w'
            ? a
            : { ...a, value: String(Math.max(1, Math.round(Number(a.value) * scale))) },
        ),
      } as OoxmlElement;
    }
    if (style?.tableWidth != null) {
      const width = widthOf(style.tableWidth);
      props.push(node('tblW', { type: 'pct', w: width }));
      // Fixed-layout tables also have absolute column/cell widths. Change
      // those proportionally so Word does not expand a shrunken table again.
      const grid = child(item, 'tblGrid');
      if (grid) {
        const widths = grid.children.flatMap((n) =>
          isElement(n) && n.localName === 'gridCol' ? [Number(attr(n, 'w'))] : [],
        );
        if (widths.length && widths.every((w) => Number.isFinite(w) && w > 0)) {
          scale = (available * 20 * width) / 5000 / widths.reduce((sum, w) => sum + w, 0);
          item = set(item, [
            replace(
              grid,
              grid.children.map((n) => (isElement(n) && n.localName === 'gridCol' ? resize(n) : n)),
            ),
          ]);
        }
      }
    }
    if (style?.tableBorder) props.push(borders(style.tableBorder));
    if (props.length) item = set(item, [set(child(item, 'tblPr') ?? node('tblPr'), props)]);
    const count = item.children.filter((n) => isElement(n) && n.kind === 'tableRow').length;
    let row = -1;
    return replace(
      item,
      item.children.map((tr) => {
        if (tr.kind !== 'tableRow') return tr;
        row++;
        let col = -1;
        return replace(
          tr,
          tr.children.map((tc) => {
            if (tc.kind !== 'tableCell') return tc;
            const format = formats.get(row + '/' + ++col);
            const props: OoxmlElement[] = [];
            const size = child(child(tc, 'tcPr'), 'tcW');
            if (scale !== 1 && size && attr(size, 'type') === 'dxa') props.push(resize(size));
            if (style?.tableBorder) props.push(borders(style.tableBorder, row, count - 1));
            if (format?.cellFill) props.push(fill(format.cellFill));
            if (!props.length) return tc;
            return set(tc, [set(child(tc, 'tcPr') ?? node('tcPr'), props)]);
          }),
        );
      }),
    );
  }

  const children: OoxmlNode[] = [];
  let number = 0,
    section = 0;
  let pending: Block[][][] | undefined;
  for (const [i, item] of body.children.entries()) {
    section = layout.blocks.get(item.id)?.section ?? section;
    const page = layout.pages[section];
    const available = page ? page.width - page.left - page.right : 468;
    const formats = item.kind === 'table' ? changes.get(++number) : undefined;
    children.push(formats && isElement(item) ? editTable(item, formats, available) : item);
    if (!pending) pending = newTables.get(item.id);
    if (!pending) continue;
    newTables.delete(item.id);
    // A tracked join has visually disappeared, but its struck paragraphs
    // must stay adjacent until Word accepts or rejects the revision.
    if (item.kind === 'paragraph' && child(child(child(item, 'pPr'), 'rPr'), 'del')) continue;
    for (const [j, rows] of pending.entries()) {
      children.push(table(rows, available));
      // Keep adjacent tables distinct and a trailing paragraph in the story.
      if (j + 1 < pending.length || body.children[i + 1]?.kind !== 'paragraph') children.push(node('p'));
    }
    pending = undefined;
  }
  if (newTables.size || pending) throw Error('未找到新表格的原文位置。');
  const updated = replaceChildren(part, body.id, children);
  if (!updated.ok) throw Error('无法安全写入 Word 表格。');
  return withPart(pkg, updated.part);
}
