import { displayText, MAX_FILE, targetFor } from '../document/model.ts';
import { validCitation, type Citation } from './citations.ts';

export type Part = { location: string; text: string };
export type Reference = { title: string; parts: Part[]; citations?: Citation[]; manual?: boolean };
export type Clip = { source: Reference; part: Part };
export const MAX_CLIPS = 3;
const PART_LENGTH = 1600;
const MAX_LIBRARY = 5 * 1024 * 1024;
const tooLarge = '文献库提取的文字最多 5 MB，请移除部分文献或导入节选。';
const unreadable = '没有可提取的文字。扫描件请先做 OCR，或导入文字版。';

export function validateLibrary(items: Reference[]) {
  const text = (s: string, limit: number) => typeof s === 'string' && s.trim() && s.length <= limit;
  if (
    !Array.isArray(items) ||
    items.some(
      (r) =>
        !text(r.title, 200) ||
        !Array.isArray(r.parts) ||
        !r.parts.length ||
        r.parts.some((p: Part) => !text(p.text, PART_LENGTH) || !text(p.location, 80)),
    )
  ) {
    throw Error('文献格式无效。');
  }
  const numbers = new Set<number>();
  for (const source of items) {
    const entries = source.citations === undefined ? [] : source.citations;
    const indices = new Set<number>();
    if (
      !Array.isArray(entries) ||
      (source.manual !== undefined &&
        (source.manual !== true || source.parts.length !== 1 || entries.length !== 1))
    )
      throw Error('引用条目格式无效。');
    for (const c of entries) {
      if (!validCitation(c, source) || numbers.has(c.number) || indices.has(c.index))
        throw Error('请检查引用编号、题名和作者等信息。');
      indices.add(c.index);
      numbers.add(c.number);
    }
  }
  if (new TextEncoder().encode(JSON.stringify(items)).length > MAX_LIBRARY) throw Error(tooLarge);
}

// Keep source locations stable, including the original page numbers of PDFs
// with empty or image-only pages. Prefer a sentence boundary for long passages.
export function makeReference(title: string, sections: Iterable<Part>): Reference {
  const parts: Part[] = [];
  let size = 0;
  for (const section of sections) {
    let rest = section.text.replaceAll('\0', '').trim();
    size += rest.length;
    if (size > MAX_LIBRARY || parts.length > 30000) throw Error(tooLarge);
    let n = 0;
    while (rest) {
      let end = PART_LENGTH;
      if (rest.length > end) {
        const head = rest.slice(0, end);
        const stop = Math.max(...['。', '！', '？', '. ', '\n', ' '].map((s) => head.lastIndexOf(s)));
        if (stop >= end / 2) end = stop + 1;
        else if (/[\uD800-\uDBFF]/.test(head.at(-1)!)) end--;
      }
      const label = n || rest.length > end ? ' · ' + ++n : '';
      parts.push({ location: section.location.slice(0, 68) + label, text: rest.slice(0, end).trim() });
      rest = rest.slice(end).trimStart();
    }
  }
  if (!parts.length) throw Error(unreadable);
  const result = { title: title.trim().slice(0, 200), parts };
  validateLibrary([result]);
  return result;
}

// Keep identifying fields accessible in the first excerpt even when an
// abstract occurs first and spans several excerpts.
function metadataFirst(lines: string[]) {
  const isAbstract = (s: string) => /^(?:abstract = |(?:AB|N2)  - )/iu.test(s);
  return [...lines.filter((s) => !isAbstract(s)), ...lines.filter(isAbstract)].join('\n');
}

// Extract bibliographic fields only. Keep local paths, private notes and tags
// from reference managers out of the preview as well as the model request.
function* bibliography(text: string, ris: boolean): Generator<Part> {
  let index = 0;
  if (ris) {
    for (const record of text.split(/^TY  -\s*/m).slice(1)) {
      const fields = record
        .split('\n')
        .filter((s) => /^(TI|T1|T2|AU|A1|PY|Y1|DO|JO|JF|JA|VL|IS|SP|EP|AB|N2)  - /i.test(s));
      if (fields.length) yield { location: '条目 ' + ++index, text: metadataFirst(fields) };
    }
  } else {
    for (const record of text.split(/^[ \t]*@(?=[a-z]+\s*[{(])/im).slice(1)) {
      const key = /^(?!comment\b|string\b|preamble\b)[a-z]+\s*[{(]\s*([^,\s]+)\s*,/i.exec(record);
      if (!key) continue;
      const fields: string[] = [];
      // Walk balanced braces, including nested title capitalization and
      // multiline values, instead of splitting all fields on commas.
      const assignment = /\b([a-z][\w-]*)\s*=\s*/gi;
      assignment.lastIndex = key[0].length;
      for (let m; (m = assignment.exec(record)); ) {
        const start = assignment.lastIndex;
        const opening = record[start];
        let depth = 0,
          i = start;
        for (; i < record.length; i++) {
          const c = record[i];
          if (c === '\\') {
            i++;
            continue;
          }
          if (c === '{') depth++;
          if (c === '}') depth--;
          if (
            opening === '{'
              ? depth === 0
              : opening === '"'
                ? i > start && c === '"' && depth === 0
                : /[,})\n]/.test(c)
          )
            break;
        }
        if (
          /^(author|editor|title|booktitle|journal|journaltitle|howpublished|year|date|publisher|volume|number|pages|doi|abstract)$/i.test(
            m[1],
          )
        ) {
          const value = (
            opening === '{' || opening === '"' ? record.slice(start + 1, i) : record.slice(start, i)
          ).trim();
          if (value) fields.push(m[1] + ' = ' + value.replace(/\s*\n\s*/gu, ' '));
        }
        assignment.lastIndex = i + 1;
      }
      if (fields.length) {
        index++;
        yield { location: key[1], text: key[1] + '\n' + metadataFirst(fields) };
      }
    }
  }
  if (!index) throw Error('未识别到 ' + (ris ? 'RIS' : 'BibTeX') + ' 条目，请检查导出格式。');
}

export async function readReference(file: File, signal?: AbortSignal): Promise<Reference> {
  if (!file.size || file.size > MAX_FILE) throw Error('文件为空或超过 20 MB。');
  const ext = file.name.split('.').at(-1)!.toLowerCase();
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal?.throwIfAborted();
  if (ext === 'pdf') {
    const { readPdf } = await import('./pdf.ts');
    return makeReference(file.name, await readPdf(bytes, signal));
  }
  if (ext === 'docx') {
    const { readWord } = await import('../document/word.ts');
    return makeReference(
      file.name,
      readWord(file.name, bytes).blocks.map((block, i) => ({
        location: '第 ' + (i + 1) + ' 段',
        text: displayText(targetFor(block)),
      })),
    );
  }
  if (!['txt', 'md', 'bib', 'ris'].includes(ext))
    throw Error('请选择 PDF、DOCX、TXT、Markdown、BibTeX 或 RIS 文件。');
  if ((ext === 'txt' || ext === 'md') && file.size > MAX_LIBRARY) throw Error(tooLarge);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n');
  } catch {
    throw Error('请使用 UTF-8 编码的文件。');
  }
  if (ext === 'bib' || ext === 'ris') return makeReference(file.name, bibliography(text, ext === 'ris'));
  return makeReference(
    file.name,
    text.split(/\n[ \t]*\n+/).map((text, i) => ({ location: '第 ' + (i + 1) + ' 段', text })),
  );
}
