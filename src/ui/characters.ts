// Offsets are UTF-16 code units throughout the editor. Older webviews may
// lack Segmenter, but a movement or deletion must never split a surrogate pair.
const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : undefined;

export function characterAt(value: string, at: number) {
  if (at < 0 || at >= value.length) return;
  const part = graphemes?.segment(value).containing(at);
  if (part) return { start: part.index, end: part.index + part.segment.length };
  const start = at > 0 && value.codePointAt(at - 1)! > 0xffff ? at - 1 : at;
  return { start, end: start + (value.codePointAt(start)! > 0xffff ? 2 : 1) };
}
