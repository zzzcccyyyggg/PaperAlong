// Word's soft return (VT), page break (FF) and Unicode line separators
// become structural breaks in the editor. Leave validation of fields, raw
// control codes and reserved placeholders to the caller.
export function proseSpacing(text: string, limit = Infinity) {
  const lines = text.replace(/\r\n?|[\v\f\u0085\u2028\u2029]/gu, '\n');
  const expanded = lines.replace(/\t/gu, '  ');
  // A previously stored proposal or IME commit may already fill its field.
  // Never make it too long to save, or truncate the end of the wording.
  return expanded.length > limit ? lines.replace(/\t/gu, ' ') : expanded;
}
