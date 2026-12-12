import {
  ACCEPTED_RUN_PROPERTIES,
  authoredProperties,
  propertyContainer,
  type OoxmlElement,
  type OoxmlParagraphNode,
  type OoxmlProperty,
  type ParagraphOffsetIndex,
} from '@docx-editor.dev/core/store';
import {
  cascadeParagraphFormatting,
  cascadeRunProperties,
  paragraphLineSpacing,
  paragraphShading,
  paragraphSpacing,
  resolveRunStyle,
  type StyleCascadeTable,
} from '@docx-editor.dev/core/layout';
import type { Block, Span, WordFont, WordParagraph, WordRun } from './model.ts';
import { addStyle, emphasis } from './wordChanges.ts';

const properties = new Set([...ACCEPTED_RUN_PROPERTIES, 'rStyle', 'rtl', 'cs', 'shd', 'lang']);
const highlight = new Map(
  Object.entries({
    black: '000000',
    blue: '0000FF',
    cyan: '00FFFF',
    green: '00FF00',
    magenta: 'FF00FF',
    red: 'FF0000',
    yellow: 'FFFF00',
    white: 'FFFFFF',
    darkBlue: '000080',
    darkCyan: '008080',
    darkGreen: '008000',
    darkMagenta: '800080',
    darkRed: '800000',
    darkYellow: '808000',
    darkGray: '808080',
    lightGray: 'C0C0C0',
  }),
);

function color(value?: string | null) {
  return value && /^[\da-f]{6}$/iu.test(value) ? '#' + value.toUpperCase() : undefined;
}

// Only pass individual family names to the UI. Never take CSS declarations,
// font URLs or a whole fallback list from an uploaded document.
function family(value: string | null) {
  const name = value?.trim();
  if (name && name.length <= 160 && !/[\u0000-\u001f"'\\,;(){}]/u.test(name)) return name;
}

function appearance(props: readonly OoxmlProperty[], cascade: StyleCascadeTable): WordFont {
  const r = resolveRunStyle(props, cascade.themeFonts);
  return {
    font: family(r.fontFamily),
    eastAsia: family(r.fontFamilyEastAsia),
    sizePt: Math.max(1, Math.min(512, r.fontSizePt)),
    color: color(r.color),
    background: color(highlight.get(r.highlight ?? '') ?? r.shading),
    spacingPt: Math.max(-100, Math.min(100, r.characterSpacingPt)),
    bold: r.bold,
    italic: r.italic,
    strike: r.strike || r.doubleStrike,
    underline: !!r.underline,
    caps: r.caps,
    smallCaps: r.smallCaps,
    vertical:
      r.verticalAlign === 'baseline' ? undefined : r.verticalAlign === 'subscript' ? 'sub' : 'super',
  };
}

// Word stores absolute indents in twips, and character indents in hundredths
// of a character. Preserve the authored unit rather than guessing a glyph width.
function indent(
  word: WordParagraph,
  side: 'left' | 'right' | 'firstLine',
  chars?: string,
  twips?: string,
  sign = 1,
) {
  const n = Number(chars ?? twips);
  if (!Number.isFinite(n)) return;
  word[`${side}Em`] = chars == null ? undefined : sign * Math.max(-100, Math.min(100, n / 100));
  word[`${side}Pt`] = chars != null ? undefined : sign * Math.max(-1584, Math.min(1584, n / 20));
}

function paragraphStyle(
  cascade: StyleCascadeTable,
  props: readonly OoxmlProperty[],
  run: readonly OoxmlProperty[],
) {
  const spacing = paragraphSpacing(props);
  const line = paragraphLineSpacing(props);
  const word: WordParagraph = {
    ...appearance(run, cascade),
    runs: [],
    beforePt: spacing.before,
    afterPt: spacing.after,
    lineRule: line.rule,
    line: line.rule === 'auto' ? line.value / 240 : undefined,
    linePt: line.rule === 'auto' ? undefined : line.value,
    shading: color(paragraphShading(props)),
  };
  let alignment: Block['alignment'];
  for (const { localName, attributes: attrs } of props) {
    if (!attrs) continue;
    if (localName === 'jc') {
      const val = attrs.val;
      if (val === 'both' || val === 'distribute') alignment = 'justify';
      else if (val === 'center' || val === 'left' || val === 'right') alignment = val;
      else if (val === 'start' || val === 'end') alignment = val === 'start' ? 'left' : 'right';
    }
    if (localName === 'ind') {
      indent(word, 'left', attrs.startChars ?? attrs.leftChars, attrs.start ?? attrs.left);
      indent(word, 'right', attrs.endChars ?? attrs.rightChars, attrs.end ?? attrs.right);
      if (attrs.hangingChars != null || attrs.hanging != null)
        indent(word, 'firstLine', attrs.hangingChars, attrs.hanging, -1);
      else indent(word, 'firstLine', attrs.firstLineChars, attrs.firstLine);
    }
  }
  const firstLineEm =
    word.firstLineEm ?? (word.firstLinePt == null ? undefined : word.firstLinePt / word.sizePt!);
  return {
    word,
    alignment,
    firstLineEm: firstLineEm == null ? undefined : Math.max(-4, Math.min(4, firstLineEm)),
  };
}

export function defaultBodyStyle(cascade: StyleCascadeTable) {
  const { paragraphProperties, runProperties } = cascadeParagraphFormatting(cascade, undefined);
  return paragraphStyle(cascade, paragraphProperties, runProperties);
}

export function projectStyles(
  block: Block,
  p: OoxmlParagraphNode,
  index: ParagraphOffsetIndex,
  nodes: Map<string, OoxmlElement>,
  cascade: StyleCascadeTable,
  deleted: Span[],
) {
  const { paragraphProperties, runProperties, markRunProperties } = cascadeParagraphFormatting(
    cascade,
    propertyContainer(p, 'paragraphProperties', 'pPr'),
  );
  const style = paragraphStyle(
    cascade,
    paragraphProperties,
    block.text ? runProperties : markRunProperties,
  );
  const runs: WordRun[] = style.word.runs;
  // The offset index includes tracked deletions. Omit their runs and remap the
  // following spans to the accepted text, in one forward walk.
  let removed = 0,
    cursor = 0;
  for (const segment of index.segments) {
    const { start, end } = segment;
    while (deleted[cursor]?.end <= start) {
      const span = deleted[cursor++];
      removed += span.end - span.start;
    }
    if (deleted[cursor]?.start < end || start === end) continue;
    const run = nodes.get(segment.formatRunIds?.[0] ?? segment.runId);
    const authored = run
      ? authoredProperties(propertyContainer(run, 'runProperties', 'rPr'), properties)
      : [];
    const font = appearance(cascadeRunProperties(runProperties, authored, cascade), cascade);
    addStyle(runs, { start: start - removed, end: end - removed, ...font });
  }
  // Documents often put the entire paragraph's type size in direct rPr.
  // The line box and caret on an emptied paragraph should use it as well.
  if (runs.length === 1) {
    const { start: _start, end: _end, ...font } = runs[0];
    Object.assign(style.word, font);
  }
  Object.assign(block, style);
  block.styles = emphasis(runs);
}
