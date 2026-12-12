import type { CSSProperties } from 'react';
import {
  bodyStoryRoot,
  PAGE_BREAK_CHAR,
  paragraphTextOf,
  propertyContainer,
  resolveHeaderFooterPartsBySection,
  storyParagraphs,
  stylesPartOf,
  walkStoryBlocks,
  type HeaderFooterParts,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPackage,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import {
  applyLineSpacing,
  buildStyleCascadeTable,
  cascadeParagraphFormatting,
  enumerateDocumentSections,
  geometryOfSection,
  paragraphBreaksBefore,
  paragraphLineSpacing,
  paragraphSpacing,
  resolveRunStyle,
  readCellBorders,
  readTableBorders,
  resolveTableCellBorderGrid,
  type CellBorderBox,
  type ResolvedTableBorderEdge,
  type StyleDefinition,
  type TableBorderBox,
  type StyleCascadeTable,
} from '@docx-editor.dev/core/layout';
import type { Block } from './model.ts';

// All distances are points. Tables use CSS lengths and column percentages.
export type WordPage = {
  width: number;
  height: number;
  top: number;
  right: number;
  bottom: number;
  left: number;
  headerTop: number;
  footerBottom: number;
  header?: string;
  footer?: string;
  firstHeader?: string;
  firstFooter?: string;
  evenHeader?: string;
  evenFooter?: string;
  numberStart?: number;
  numberFormat?: string;
};
export type WordBlockLayout = {
  section: number;
  breakBefore: boolean;
  breakAfter: boolean;
  breakOffsets: number[];
  blankBefore: number;
};
export type WordCell = { style: CSSProperties; rowSpan: number; colSpan: number };
export type WordTable = { style: CSSProperties; columns: number[]; cells: WordCell[][] };
export type WordLayout = {
  pages: WordPage[];
  blocks: Map<string, WordBlockLayout>;
  tables: Map<number, WordTable>;
};

function elements(node?: OoxmlNode, name?: string): OoxmlElement[] {
  if (!node || node.kind === 'textValue') return [];
  const children: readonly OoxmlNode[] = node.children;
  return children.filter(
    (n): n is OoxmlElement => n.kind !== 'textValue' && (!name || n.localName === name),
  );
}
const child = (node: OoxmlNode | undefined, name: string) =>
  elements(node, name)[0] as OoxmlElement | undefined;
const attr = (node?: OoxmlElement, key = 'val') =>
  node?.attributes.find((a) => a.localName === key)?.value;
const on = (node?: OoxmlElement) => !!node && !['false', '0', 'off'].includes(attr(node) ?? '');
const limited = (n: number, max: number, fallback = 0) =>
  Number.isFinite(n) && n >= 0 ? Math.min(n, max) : fallback;

// Display cached text, never instructions. A page field can be one fldSimple
// or a run-level begin/instruction/separator/cache/end sequence.
function furnitureText(part: OoxmlPart) {
  const pageToken = (s: string) =>
    /^\s*PAGE\b/i.test(s) ? '{page}' : /^\s*NUMPAGES\b/i.test(s) ? '{pages}' : '';
  const paragraphs: string[] = [];
  const fields: { code: string; show: boolean }[] = [];
  for (const p of storyParagraphs(part.root)) {
    let text = '';
    function walk(n: OoxmlElement) {
      const name = n.localName;
      if (
        name === 'del' ||
        name === 'moveFrom' ||
        name === 'pPr' ||
        name === 'rPr' ||
        name === 'drawing' ||
        (name === 'r' && on(child(child(n, 'rPr'), 'vanish')))
      )
        return;
      const field = fields.at(-1);
      if (name === 'fldChar') {
        const type = attr(n, 'fldCharType');
        if (type === 'begin') fields.push({ code: '', show: false });
        if (type === 'separate' && field) {
          const token = pageToken(field.code);
          if (token && fields.slice(0, -1).every((f) => f.show)) text += token;
          field.show = !token;
        }
        if (type === 'end') fields.pop();
        return;
      }
      if (name === 'instrText') {
        if (field) for (const c of n.children) if (c.kind === 'textValue') field.code += c.value;
        return;
      }
      if (name === 't' || name === 'tab' || name === 'br') {
        if (fields.some((f) => !f.show)) return;
        if (name === 't') {
          for (const c of n.children) if (c.kind === 'textValue') text += c.value;
        } else text += name === 'tab' ? '\t' : '\n';
        return;
      }
      if (name === 'fldSimple') {
        const token = pageToken(attr(n, 'instr') ?? '');
        if (token) {
          if (fields.every((f) => f.show)) text += token;
          return;
        }
      }
      for (const c of elements(n)) walk(c);
    }
    for (const run of elements(p)) walk(run);
    paragraphs.push(text);
  }
  return paragraphs.join('\n').trimEnd();
}

function furniture(cache: Map<OoxmlPart, string>, parts?: HeaderFooterParts) {
  if (!parts) return {};
  function read(part?: OoxmlPart) {
    if (!part) return '';
    if (!cache.has(part)) cache.set(part, furnitureText(part));
    return cache.get(part)!;
  }
  return {
    header: read(parts.headers.get('default')),
    footer: read(parts.footers.get('default')),
    firstHeader: parts.titlePage ? read(parts.headers.get('first')) : undefined,
    firstFooter: parts.titlePage ? read(parts.footers.get('first')) : undefined,
    evenHeader: parts.evenAndOddHeaders ? read(parts.headers.get('even')) : undefined,
    evenFooter: parts.evenAndOddHeaders ? read(parts.footers.get('even')) : undefined,
  };
}

export function readWordLayout(
  pkg: OoxmlPackage,
  part: OoxmlPart,
  blocks: Block[],
  cascade: StyleCascadeTable = buildStyleCascadeTable(stylesPartOf(pkg)?.root ?? null),
): WordLayout {
  const sections = enumerateDocumentSections(part);
  const variants = resolveHeaderFooterPartsBySection(pkg);
  const settings = pkg.parts.get('/word/settings.xml')?.root;
  const flags = {
    gutterAtTop: on(child(settings, 'gutterAtTop')),
    mirrorMargins: on(child(settings, 'mirrorMargins')),
    evenAndOddHeaders: on(child(settings, 'evenAndOddHeaders')),
  };
  const cache = new Map<OoxmlPart, string>();
  const pages = sections.map(({ properties }, i) => {
    const geometry = geometryOfSection(properties, flags);
    const width = Math.max(72, limited(geometry.width, 1584, 612)),
      height = Math.max(72, limited(geometry.height, 1584, 792));
    const { top, right, bottom, left } = geometry.margin;
    return {
      width,
      height,
      top: limited(Math.abs(top), height * 0.48),
      right: limited(right, width * 0.48),
      bottom: limited(Math.abs(bottom), height * 0.48),
      left: limited(left, width * 0.48),
      headerTop: limited(geometry.headerDistance ?? 36, height * 0.48),
      footerBottom: limited(geometry.footerDistance ?? 36, height * 0.48),
      numberStart: properties.pageNumbering?.start,
      numberFormat: properties.pageNumbering?.fmt,
      ...furniture(cache, variants[i]),
    };
  });
  const result: WordLayout = { pages, blocks: new Map(), tables: new Map() };
  const root = bodyStoryRoot(part);
  if (!root || root.kind === 'textValue') return result;
  const items: OoxmlElement[] = [];
  walkStoryBlocks(root.children, 0, (item) => items.push(item));
  const byId = new Map(blocks.map((b) => [b.id, b]));
  let blank = 0,
    previousAfter = 0,
    blankAfter = 0,
    pendingBreak = false;
  // The renderer already applies max(previous.after, current.before).
  // Add only the spacing and line boxes lost by eliding the blank rows.
  function consumeBlank(before: number, after: number) {
    const extra = blank ? blank + Math.max(blankAfter, before) - Math.max(previousAfter, before) : 0;
    previousAfter = after;
    blank = blankAfter = 0;
    return Math.max(0, extra);
  }
  function forcePage() {
    pendingBreak = true;
    blank = previousAfter = blankAfter = 0;
  }
  for (const [i, section] of sections.entries()) {
    const { width, height } = pages[i];
    if (
      i &&
      (section.properties.breakType !== 'continuous' ||
        width !== pages[i - 1].width ||
        height !== pages[i - 1].height)
    ) {
      forcePage();
    }
    for (const item of items.slice(section.blockStart, section.blockEndExclusive)) {
      if (item.kind !== 'paragraph') {
        let table: number | undefined;
        for (const p of elements(item, 'tr').flatMap((row) =>
          elements(row, 'tc').flatMap((cell) => storyParagraphs(cell)),
        )) {
          const block = byId.get(p.id);
          if (!block) continue;
          table ??= block.cell?.table;
          result.blocks.set(block.id, {
            section: i,
            breakBefore: pendingBreak,
            breakAfter: false,
            blankBefore: consumeBlank(0, 0),
            breakOffsets: [],
          });
          pendingBreak = false;
        }
        if (table !== undefined) result.tables.set(table, tableLayout(item, cascade, byId));
        continue;
      }
      const block = byId.get(item.id);
      const props = propertyContainer(item, 'paragraphProperties', 'pPr');
      const { paragraphProperties, markRunProperties } = cascadeParagraphFormatting(cascade, props);
      const text = block?.text ?? paragraphTextOf(part, item.id) ?? '';
      const breakOffsets = Array.from(text.matchAll(/\f/gu), (m) => m.index);
      if (
        paragraphBreaksBefore(paragraphProperties) ||
        (breakOffsets.length && breakOffsets[0] < text.length - text.trimStart().length)
      )
        forcePage();
      const spacing = paragraphSpacing(paragraphProperties);
      if (!block) {
        // Older workspace indices exclude layout-only blank paragraphs. Keep
        // their vertical extent without adding editable identities or offsets.
        if (text.includes(PAGE_BREAK_CHAR) || text.trim()) continue;
        const size = resolveRunStyle(markRunProperties).fontSizePt;
        const line = paragraphLineSpacing(paragraphProperties);
        const natural = limited(size, 300, 11) * 1.2;
        const box = applyLineSpacing(line, natural, natural * 0.8);
        blank = limited(
          blank + Math.max(blank ? blankAfter : previousAfter, spacing.before) + box.height,
          height,
        );
        blankAfter = spacing.after;
        continue;
      }
      const breakAfter =
        breakOffsets.length > 0 && text.slice(text.trimEnd().length).includes(PAGE_BREAK_CHAR);
      const blankBefore = consumeBlank(spacing.before, breakAfter ? 0 : spacing.after);
      result.blocks.set(block.id, {
        section: i,
        breakBefore: pendingBreak,
        breakAfter,
        blankBefore,
        breakOffsets,
      });
      pendingBreak = false;
    }
  }
  return result;
}

// Styles are resolved base-first, with local properties overriding inherited
// ones. Only measured lengths, whitelisted keywords and RGB enter CSS.
type Props = (OoxmlElement | undefined)[];
function last(props: Props, key: string) {
  for (let i = props.length - 1; i >= 0; i--) {
    const value = child(props[i], key);
    if (value) return value;
  }
}
function tableStyles(cascade: StyleCascadeTable, id: string | null): StyleDefinition[] {
  const styles: StyleDefinition[] = [];
  while (id && styles.length < 32) {
    const style = cascade.styles.get(id);
    if (!style || style.type !== 'table' || styles.includes(style)) break;
    styles.unshift(style);
    id = style.basedOn;
  }
  return styles;
}
function borders<T extends CellBorderBox>(props: Props, read: (p?: OoxmlElement) => T): T {
  const merged = { ...read(undefined) };
  for (const source of props) {
    if (!source) continue;
    const current = read(source);
    for (const [key, value] of Object.entries(current)) {
      if (value?.state !== 'omitted') Object.assign(merged, { [key]: value });
    }
  }
  return merged;
}
const rgb = (s?: string | null) => (s && /^[a-fA-F0-9]{6}$/.test(s) ? '#' + s : undefined);
function edge(border?: ResolvedTableBorderEdge) {
  if (!border) return 'none';
  const kind = border.line ?? border.style;
  const style =
    kind === 'double' || kind === 'triple'
      ? 'double'
      : kind === 'dotted'
        ? 'dotted'
        : /dash/i.test(kind)
          ? 'dashed'
          : 'solid';
  return limited(border.widthPt, 12) + 'pt ' + style + ' ' + (rgb(border.color) ?? '#000000');
}
function points(node?: OoxmlElement, fallback = 0) {
  return !node || (attr(node, 'type') ?? 'dxa') !== 'dxa'
    ? fallback
    : limited(Number(attr(node, 'w')) / 20, 1584, fallback);
}
function cellStyle(props: Props, defaults: Props, height: number): CSSProperties {
  const margins = [...defaults, ...props.map((p) => child(p, 'tcMar'))];
  const size = (key: string, fallback = 0) => points(last(margins, key), fallback) + 'pt';
  const align = attr(last(props, 'vAlign'));
  return {
    paddingTop: size('top'),
    paddingBottom: size('bottom'),
    paddingLeft: size(last(margins, 'start') ? 'start' : 'left', 5.4),
    paddingRight: size(last(margins, 'end') ? 'end' : 'right', 5.4),
    height: height ? height + 'pt' : undefined,
    verticalAlign: align === 'center' ? 'middle' : align === 'bottom' ? 'bottom' : 'top',
    backgroundColor: rgb(attr(last(props, 'shd'), 'fill')) ?? 'transparent',
  };
}

function tableLayout(
  item: OoxmlElement,
  cascade: StyleCascadeTable,
  byId: Map<string, Block>,
): WordTable {
  const direct = child(item, 'tblPr');
  const styles = tableStyles(cascade, attr(child(direct, 'tblStyle')) ?? cascade.defaultTableStyleId);
  const props = [...styles.map((s) => s.tablePropertiesNode), direct];
  const outside: TableBorderBox = borders(props, readTableBorders);
  const defaults = props.map((p) => child(p, 'tblCellMar'));
  const look = last(props, 'tblLook');
  const flag = (key: string, mask: number) => {
    const value = attr(look, key);
    return value === undefined
      ? !!(parseInt(attr(look) ?? '0', 16) & mask)
      : ['true', '1', 'on'].includes(value);
  };
  const firstRow = flag('firstRow', 32),
    lastRow = flag('lastRow', 64);
  const firstCol = flag('firstColumn', 128),
    lastCol = flag('lastColumn', 256);
  const bandRows = !flag('noHBand', 512),
    bandCols = !flag('noVBand', 1024);
  const rows = elements(item, 'tr');
  const widths = elements(child(item, 'tblGrid'), 'gridCol').map((g) => points(g));
  const nColumns = widths.length;
  type GridCell = {
    gridColumn: number;
    gridSpan: number;
    vMergeContinue: boolean;
    borders: CellBorderBox;
    mergeRowSpan?: number;
    result: WordCell;
  };
  let previous = new Map<number, GridCell>();
  let count = nColumns;
  const cells = rows.map((row, r) => {
    const next = new Map<number, GridCell>();
    const tr = child(row, 'trPr');
    const height = limited(Number(attr(child(tr, 'trHeight'))) / 20, 1584);
    let gridColumn = Math.trunc(limited(Number(attr(child(tr, 'gridBefore'))), 256));
    const rowCells = elements(row, 'tc');
    const mapped = rowCells.map((cell, c) => {
      const tc = child(cell, 'tcPr');
      const conditions = [
        'wholeTable',
        bandCols && (c + Number(firstCol)) % 2 === 0 ? 'band1Vert' : bandCols ? 'band2Vert' : '',
        bandRows && (r + Number(firstRow)) % 2 === 0 ? 'band1Horz' : bandRows ? 'band2Horz' : '',
        firstCol && !c ? 'firstCol' : '',
        lastCol && c === rowCells.length - 1 ? 'lastCol' : '',
        firstRow && !r ? 'firstRow' : '',
        lastRow && r === rows.length - 1 ? 'lastRow' : '',
      ].filter(Boolean);
      const inherited = styles.flatMap((s) => [
        s.tableCellPropertiesNode,
        ...conditions.map((name) => child(s.conditionalTableFormats.get(name), 'tcPr')),
      ]);
      const sources = [...inherited, tc];
      const gridSpan = Math.max(1, Math.trunc(limited(Number(attr(child(tc, 'gridSpan'))), 256, 1)));
      const merge = child(tc, 'vMerge');
      const result = { style: cellStyle(sources, defaults, height), colSpan: gridSpan, rowSpan: 1 };
      const record: GridCell = {
        gridColumn,
        gridSpan,
        vMergeContinue: false,
        borders: borders(sources, readCellBorders),
        result,
      };
      const anchor = previous.get(gridColumn);
      if (merge && attr(merge) === 'restart') next.set(gridColumn, record);
      else if (
        merge &&
        anchor &&
        anchor.gridSpan === gridSpan &&
        !storyParagraphs(cell).some((p) => byId.get(p.id)?.text.trim())
      ) {
        anchor.mergeRowSpan = ++anchor.result.rowSpan;
        record.vMergeContinue = true;
        record.result.rowSpan = 0;
        next.set(gridColumn, anchor);
      }
      if (!nColumns && gridSpan === 1 && !widths[gridColumn])
        widths[gridColumn] = points(child(tc, 'tcW'));
      gridColumn += gridSpan;
      return record;
    });
    count = Math.max(count, gridColumn);
    previous = next;
    return mapped;
  });
  // Bound work even for malformed grids with very large spans or missing cells.
  const bounded = count > 0 && count <= 512 && count * rows.length <= 500000;
  const grid = bounded ? resolveTableCellBorderGrid(cells, outside, count) : [];
  const output = cells.map((row, r) =>
    row.map(({ result }, c) => {
      const edges = grid[r]?.[c];
      Object.assign(result.style, {
        borderTop: edge(edges?.top),
        borderBottom: edge(edges?.bottom),
        borderLeft: edge(edges?.left),
        borderRight: edge(edges?.right),
      });
      return result;
    }),
  );
  const sum = widths.reduce((total, w) => total + w, 0);
  const columns =
    bounded && sum && widths.length === count && Array.from(widths).every(Boolean)
      ? widths.map((w) => (w * 100) / sum)
      : [];
  const size = last(props, 'tblW');
  const raw = attr(size, 'w') ?? '';
  const pct =
    attr(size, 'type') === 'pct'
      ? limited(raw.endsWith('%') ? Number(raw.slice(0, -1)) : Number(raw) / 50, 100)
      : 0;
  const width = points(size) || Math.min(sum, 1584);
  const align = attr(last(props, 'jc'));
  const indent = points(last(props, 'tblInd'));
  return {
    style: {
      width: pct ? pct + '%' : width ? width + 'pt' : '100%',
      maxWidth: '100%',
      marginLeft: align === 'center' || align === 'right' || align === 'end' ? 'auto' : indent + 'pt',
      marginRight: align === 'center' ? 'auto' : '0',
      borderCollapse: 'collapse',
      tableLayout: columns.length ? 'fixed' : 'auto',
      backgroundColor: rgb(attr(last(props, 'shd'), 'fill')),
    },
    columns,
    cells: output,
  };
}
