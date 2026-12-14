import { Segmenter } from 'unicode-segmenter/intl-adapter';

// DOCX constructs its grapheme segmenter at module load, before callers
// can supply a custom boundary. Install the grapheme adapter first on old
// webviews only. The engine handles unsupported word segmentation itself.
if (typeof Intl.Segmenter !== 'function')
  Object.defineProperty(Intl, 'Segmenter', { value: Segmenter, configurable: true, writable: true });

const graphemes = new Intl.Segmenter('und');

export function characterAt(value: string, at: number) {
  if (at < 0 || at >= value.length) return;
  const part = graphemes.segment(value).containing(at)!;
  return { start: part.index, end: part.index + part.segment.length };
}
