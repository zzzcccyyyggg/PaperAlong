import type { Block, Target } from '../document/model.ts';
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
  while (index && / · (?:[2-9]|\d{2,})$/u.test(source.parts[index].location)) index--;
  return index;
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
  return prefix.endsWith(marker) ? text : prefix + marker + tail;
}
export function referenceText(entry: Citation) {
  return (
    '[' +
    entry.number +
    '] ' +
    [
      entry.author,
      entry.title,
      [entry.publication, entry.year].filter(Boolean).join(', '),
      entry.doi && 'DOI ' + entry.doi,
    ]
      .filter(Boolean)
      .join('. ')
  );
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
