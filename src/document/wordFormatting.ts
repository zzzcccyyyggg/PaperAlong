import {
  TreeDocumentStore,
  authoredProperties,
  findNode,
  paragraphOffsetIndex,
  propertyContainer,
  type OoxmlNode,
  type OoxmlPackage,
  type OoxmlParagraphNode,
  type OoxmlProperty,
} from '@docx-editor.dev/core/store';
import type { Block, Span } from './model.ts';
import { isNewCell } from './wordTables.ts';

type Format = NonNullable<Block['format']>;
type Run = NonNullable<Format['runs']>[number];

function runProperties(run: Run) {
  const props: OoxmlProperty[] = [];
  const set = (localName: string, val: string) => props.push({ localName, attributes: { val } });
  if (run.font) {
    const font = run.font;
    props.push({
      localName: 'rFonts',
      attributes: { ascii: font, hAnsi: font, eastAsia: font, cs: font },
    });
  }
  if (run.sizePt != null) {
    const size = String(Math.round(run.sizePt * 2));
    set('sz', size);
    set('szCs', size);
  }
  if (run.color) set('color', run.color.slice(1).toUpperCase());
  if (run.bold != null) {
    set('b', run.bold ? '1' : '0');
    set('bCs', run.bold ? '1' : '0');
  }
  if (run.italic != null) {
    set('i', run.italic ? '1' : '0');
    set('iCs', run.italic ? '1' : '0');
  }
  if (run.strike != null) {
    set('strike', run.strike ? '1' : '0');
    set('dstrike', '0');
  }
  if (run.underline != null) set('u', run.underline ? 'single' : 'none');
  if (run.vertical) set('vertAlign', run.vertical === 'baseline' ? 'baseline' : run.vertical + 'script');
  return props;
}

// Indentation and spacing contain independent values on a single element.
// Edit only attributes chosen by the user, including clearing conflicting
// character/twip and automatic/line-unit variants of the same property.
function paragraphProperties(p: OoxmlParagraphNode, format: Format, size = 11) {
  const props: OoxmlProperty[] = [];
  const direct = authoredProperties(
    propertyContainer(p, 'paragraphProperties', 'pPr'),
    new Set(['ind', 'spacing']),
  );
  const attrs = (name: string) => ({ ...direct.findLast((x) => x.localName === name)?.attributes });
  if (format.alignment)
    props.push({
      localName: 'jc',
      attributes: { val: format.alignment === 'justify' ? 'both' : format.alignment },
    });
  if (format.firstLineEm != null) {
    const ind = attrs('ind');
    for (const key of ['firstLine', 'firstLineChars', 'hanging', 'hangingChars']) delete ind[key];
    const side = format.firstLineEm < 0 ? 'hanging' : 'firstLine';
    ind[side + 'Chars'] = String(Math.round(Math.abs(format.firstLineEm) * 100));
    ind[side] = String(Math.round(Math.abs(format.firstLineEm) * size * 20));
    props.push({ localName: 'ind', attributes: ind });
  }
  if (format.line != null || format.beforePt != null || format.afterPt != null) {
    const spacing = attrs('spacing');
    if (format.line != null) {
      spacing.lineRule = 'auto';
      spacing.line = String(Math.round(format.line * 240));
    }
    for (const side of ['before', 'after'] as const) {
      const gap = format[`${side}Pt`];
      if (gap == null) continue;
      delete spacing[side + 'Lines'];
      spacing[side + 'Autospacing'] = '0';
      spacing[side] = String(Math.round(gap * 20));
    }
    props.push({ localName: 'spacing', attributes: spacing });
  }
  return props;
}

// Core positions count native deletions. Formatting addresses the latest
// wording, so a single visible range may need several writes. Never touch
// deleted text: rejecting a revision must recover its original appearance.
function visibleRanges(p: OoxmlParagraphNode) {
  const index = paragraphOffsetIndex(p);
  const ranges: (Span & { shift: number })[] = [];
  let cursor = 0,
    shift = 0;
  function keep(until: number) {
    if (until > cursor) ranges.push({ start: cursor - shift, end: until - shift, shift });
  }
  function visit(node: OoxmlNode) {
    if (node.kind === 'textValue') return;
    if (node.kind === 'revisionDelete' || node.kind === 'revisionMoveFrom') {
      const span = index.spanOf(node);
      if (span && span.end > span.start) {
        keep(span.start);
        shift += span.end - span.start;
        cursor = span.end;
      }
    } else for (const child of node.children) visit(child);
  }
  visit(p);
  keep(index.length);
  return ranges;
}

export function applyWordFormatting(pkg: OoxmlPackage, blocks: Block[], ids: Map<string, string>) {
  const styled = blocks.filter((b) => b.format || isNewCell(b));
  if (!styled.length) return pkg;
  const store = new TreeDocumentStore(pkg);
  const part = store.part;
  const changes = store.transact((ctx) => {
    for (const block of styled) {
      const paragraphId = ids.get(block.id) ?? block.id;
      const p = findNode(part, paragraphId);
      if (!p || p.kind !== 'paragraph') throw Error('找不到设置格式的文字。');
      const cell = isNewCell(block);
      if (
        cell &&
        block.text &&
        !ctx.apply({ op: 'insertText', paragraphId, offset: 0, text: block.text })
      )
        return;
      if (!block.format) continue;
      const props = paragraphProperties(p, block.format, block.word?.sizePt);
      if (props.length && !ctx.apply({ op: 'setParagraphProperties', paragraphId, properties: props }))
        return;
      const runs = block.format?.runs;
      if (!runs?.length) continue;
      const ranges = cell ? [{ start: 0, end: block.text.length, shift: 0 }] : visibleRanges(p);
      let cursor = 0;
      for (const run of runs) {
        const properties = runProperties(run);
        if (!properties.length) continue;
        while (cursor < ranges.length && ranges[cursor].end <= run.start) cursor++;
        let applied = 0;
        for (let i = cursor; i < ranges.length && ranges[i].start < run.end; i++) {
          const r = ranges[i];
          const start = Math.max(r.start, run.start) + r.shift;
          const end = Math.min(r.end, run.end) + r.shift;
          if (!ctx.apply({ op: 'setRunProperties', paragraphId, start, end, properties })) return;
          applied += end - start;
        }
        if (applied !== run.end - run.start) throw Error('格式选区与 Word 原文位置不匹配。');
      }
    }
  });
  if (!changes.ok) throw Error('此处无法安全写入 Word 格式。');
  return store.package;
}
