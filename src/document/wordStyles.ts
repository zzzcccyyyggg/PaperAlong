import {
  authoredProperties,
  propertyContainer,
  type OoxmlElement,
  type OoxmlParagraphNode,
  type ParagraphOffsetIndex,
} from '@docx-editor.dev/core/store';
import {
  cascadeParagraphFormatting,
  cascadeRunProperties,
  resolveRunStyle,
  type StyleCascadeTable,
} from '@docx-editor.dev/core/layout';
import type { Block, RunStyle, Span } from './model.ts';
import { addStyle } from './wordChanges.ts';

// Presentation in reflow mode is deliberately limited to emphasis and alignment.
// Let Core handle named styles, basedOn chains, toggles and explicit overrides.
const properties = new Set([
  'rStyle',
  'b',
  'bCs',
  'i',
  'iCs',
  'u',
  'strike',
  'dstrike',
  'vertAlign',
  'rtl',
  'cs',
]);

export function projectStyles(
  block: Block,
  p: OoxmlParagraphNode,
  index: ParagraphOffsetIndex,
  nodes: Map<string, OoxmlElement>,
  cascade: StyleCascadeTable,
  deleted: Span[],
) {
  const { paragraphProperties, runProperties } = cascadeParagraphFormatting(
    cascade,
    propertyContainer(p, 'paragraphProperties', 'pPr'),
  );
  for (const { localName, attributes: attrs } of paragraphProperties) {
    if (!attrs) continue;
    if (localName === 'jc') {
      const val = attrs.val;
      if (val === 'both' || val === 'distribute') block.alignment = 'justify';
      else if (val === 'center' || val === 'left' || val === 'right') block.alignment = val;
      else if (val === 'start' || val === 'end') block.alignment = val === 'start' ? 'left' : 'right';
    }
    if (localName === 'ind') {
      // Character indents use hundredths of a character. For twips approximate
      // one character by the paragraph's inherited point size at the reader zoom.
      const hanging = attrs.hangingChars != null || attrs.hanging != null;
      const chars = hanging ? attrs.hangingChars : attrs.firstLineChars;
      const twips = hanging ? attrs.hanging : attrs.firstLine;
      const em =
        chars != null
          ? Number(chars) / 100
          : Number(twips) / (20 * resolveRunStyle(runProperties).fontSizePt);
      if (Number.isFinite(em)) block.firstLineEm = (hanging ? -1 : 1) * Math.max(0, Math.min(4, em));
    }
  }
  const styles: RunStyle[] = [];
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
    if (!run) continue;
    const authored = authoredProperties(propertyContainer(run, 'runProperties', 'rPr'), properties);
    const r = resolveRunStyle(cascadeRunProperties(runProperties, authored, cascade));
    const span: RunStyle = { start: start - removed, end: end - removed };
    if (r.bold) span.bold = true;
    if (r.italic) span.italic = true;
    if (r.strike || r.doubleStrike) span.strike = true;
    if (r.underline) span.underline = true;
    if (r.verticalAlign !== 'baseline')
      span.vertical = r.verticalAlign === 'subscript' ? 'sub' : 'super';
    if (span.bold || span.italic || span.strike || span.underline || span.vertical)
      addStyle(styles, span);
  }
  if (styles.length) block.styles = styles;
}
