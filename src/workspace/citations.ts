import { checkCandidate, type Block, type Target } from '../document/model.ts';
import type { Reference } from './references.ts';

export const fields = {
  title: ['题名', 512],
  author: ['作者', 512],
  publication: ['刊名、出版信息或卷页', 320],
  year: ['年份', 32],
  doi: ['DOI', 256],
} as const;
export type Details = Record<keyof typeof fields, string>;
export type Citation = Details & { index: number; number: number };
export const keys = Object.keys(fields) as (keyof Details)[];

export function validCitation(c: Citation, source: Reference) {
  return (
    Number.isSafeInteger(c?.index) &&
    c.index >= 0 &&
    c.index < source.parts.length &&
    Number.isSafeInteger(c.number) &&
    c.number > 0 &&
    c.number <= 999999 &&
    keys.every(
      (k) =>
        typeof c[k] === 'string' &&
        c[k].length <= fields[k][1] &&
        !/[\x00-\x1f\x7f\u2028\u2029]/u.test(c[k]),
    ) &&
    !!c.title.trim()
  );
}

// One paper per PDF / text file, one paper per record in a BibTeX or RIS library.
// An abstract can span several excerpts. Cite its record, not the clicked excerpt.
export function recordStart(source: Reference, index: number) {
  if (!/\.(?:bib|ris)$/i.test(source.title)) return 0;
  const split = /^(.+ · )(\d+)$/u.exec(source.parts[index].location);
  if (!split) return index;
  const start = index - Number(split[2]) + 1;
  if (start < 0 || start > index) return index;
  for (let i = start; i < index; i++) {
    if (source.parts[i].location !== split[1] + (i - start + 1)) return index;
  }
  return start;
}

// A manual entry stores a copy of its bibliography line, not source text.
// A split BibTeX/RIS record has consecutive fragment labels from makeReference.
export function citationParts(source: Reference, index: number) {
  if (source.manual || !source.parts[index]) return [];
  if (!/\.(?:bib|ris)$/i.test(source.title)) return source.parts;
  const start = recordStart(source, index);
  const label = source.parts[start].location;
  let end = start + 1;
  if (label.endsWith(' · 1')) {
    while (source.parts[end]?.location === label.slice(0, -1) + (end - start + 1)) end++;
  }
  return source.parts.slice(start, end);
}

// Match UTF-16 offsets in the manuscript, never a field's display label or
// the source of a formula. Only numbers confirmed in this paper are links.
export function citationMarkers(block: Block, numbers: ReadonlySet<number>) {
  const markers: { start: number; end: number; number: number }[] = [];
  if (!numbers.size) return markers;
  let i = 0;
  for (const match of block.text.matchAll(/\[([1-9]\d{0,5})\]/gu)) {
    const number = Number(match[1]);
    if (!numbers.has(number)) continue;
    const start = match.index;
    const end = start + match[0].length;
    while (block.guards[i]?.end <= start) i++;
    if (block.guards[i]?.start < end) continue;
    markers.push({ start, end, number });
  }
  return markers;
}

export function detailsFrom(source?: Reference, index = 0): Details {
  const first = source?.parts[index]?.text ?? '';
  const bib = source?.title.toLowerCase().endsWith('.bib');
  const ris = source?.title.toLowerCase().endsWith('.ris');
  const found = new Map<string, string[]>();
  if (bib || ris) {
    for (const line of first.split('\n')) {
      const match = (bib ? /^([a-z]+) = (.+)$/i : /^([A-Z0-9]{2})  - (.+)$/i).exec(line);
      if (!match) continue;
      const field = match[1].toLowerCase();
      const value = bib ? match[2].replace(/[{}]/g, '') : match[2];
      const list = found.get(field) ?? [];
      list.push(value);
      found.set(field, list);
    }
  }
  const get = (...names: string[]) => names.map((k) => found.get(k)?.join(' and ')).find(Boolean) ?? '';
  const title = get('title', 'ti', 't1') || source?.title.replace(/\.[a-z0-9]+$/i, '') || '';
  const publication = [
    get('journal', 'journaltitle', 'booktitle', 'publisher', 'howpublished', 'jo', 'jf', 'ja', 't2'),
    [get('volume', 'vl'), get('number', 'is')].filter(Boolean).join(' / '),
    get('pages') || [get('sp'), get('ep')].filter(Boolean).join('–'),
  ]
    .filter(Boolean)
    .join(', ');
  const data = {
    title,
    author: get('author', 'editor', 'au', 'a1'),
    publication,
    year: get('year', 'date', 'py', 'y1').split(/[-/]/u)[0],
    doi: get('doi', 'do').replace(/^https?:\/\/doi\.org\//i, ''),
  };
  for (const key of keys)
    data[key] = data[key]
      .replace(/[\x00-\x1f\x7f\u2028\u2029]/gu, ' ')
      .slice(0, fields[key][1])
      .trim();
  return data;
}

export function ordered(library: Reference[]) {
  return library
    .flatMap((source) => (source.citations ?? []).map((entry) => ({ source, entry })))
    .sort((a, b) => a.entry.number - b.entry.number);
}
export function nextNumber(library: Reference[], blocks: Block[]) {
  let next = (ordered(library).at(-1)?.entry.number ?? 0) + 1;
  const existing = new Set<number>();
  for (const block of blocks) {
    for (const match of block.text.matchAll(/\[(\d{1,6})\]/gu)) existing.add(Number(match[1]));
  }
  while (existing.has(next)) next++;
  return next;
}
export function withMarker(target: Target, n: number) {
  const text = target.original;
  const tail = text.match(/[。！？；，、.,!?:;\s]*$/u)?.[0] ?? '';
  const prefix = text.slice(0, text.length - tail.length);
  const marker = '[' + n + ']';
  // The author may have selected up to, but not including, existing markers.
  const source = target.passage?.last ?? target.block;
  const following =
    !tail && source.text.slice(target.passage?.end ?? target.end).match(/^(?:\[\d{1,6}\])+/u)?.[0];
  if (following && following.includes(marker)) return text;
  const previous = prefix.lastIndexOf(marker);
  if (previous >= 0 && /^(?:\[\d{1,6}\])+$/u.test(prefix.slice(previous))) return text;
  // A bracket immediately adjoining a TeX command is parsed as an optional
  // argument on reopen. Keep the ordinary citation outside that guard.
  const last = target.guards.at(-1);
  const separate =
    target.block.latex && prefix.endsWith('⟧') && last?.label.startsWith('\\') && last.type !== 'math';
  return prefix + (separate ? ' ' : '') + marker + tail;
}

export function citationPreview(target: Target | undefined, n: number) {
  if (!target) return { reason: '先选中要标注的原文，才能插入引用。' };
  const { text } = target.block;
  const left = text.slice(Math.max(0, target.end - 7), target.end);
  if (/\[\d{0,6}$/u.test(left) && /^\d{0,6}\]/u.test(text.slice(target.end)))
    return { reason: '选文在编号中间结束，请重新选中完整的文字。' };
  const candidate = withMarker(target, n);
  const reason =
    candidate === target.original ? '选文末尾已有此编号。' : checkCandidate(target, candidate);
  return { candidate, reason };
}

export function referenceDetails(entry: Citation) {
  return [
    entry.author,
    entry.title,
    [entry.publication, entry.year].filter(Boolean).join(', '),
    entry.doi && 'DOI ' + entry.doi,
  ]
    .filter(Boolean)
    .join('. ');
}
export function referenceText(entry: Citation) {
  return '[' + entry.number + '] ' + referenceDetails(entry);
}

// This export is a portable list of confirmed fields. It never interpolates
// untrusted LaTeX commands or includes extracted text, paths or private notes.
export function bibtex(entries: Citation[]) {
  const escape = (s: string) =>
    s.replace(/[\\{}%&#_$~^]/gu, (token) => {
      if (token === '\\') return '\\textbackslash{}';
      if (token === '^') return '\\textasciicircum{}';
      if (token === '~') return '\\textasciitilde{}';
      return '\\' + token;
    });
  return (
    entries
      .map((entry) => {
        const lines = keys
          .filter((k) => entry[k])
          .map(
            (k) => '  ' + (k === 'publication' ? 'howpublished' : k) + ' = {' + escape(entry[k]) + '}',
          );
        return '@misc{pa' + entry.number + ',\n' + lines.join(',\n') + '\n}';
      })
      .join('\n\n') + '\n'
  );
}
