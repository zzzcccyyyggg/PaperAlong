import { openable, type DocumentFile, type Block, type Guard } from './model.ts';

const unsafe = '保留 LaTeX 结构，此处仅供讨论。';
const special = /[\\{}$%&_^#~]/u;

// All new paragraphs arrive as prose, including text copied from a
// bibliography. Never interpret backslashes in that prose as commands.
export function escapeTex(text: string) {
  return text.replace(/[\\{}$%&_^#~]/gu, (c) => {
    if (c === '\\') return '\\textbackslash{}';
    if (c === '~') return '\\textasciitilde{}';
    if (c === '^') return '\\textasciicircum{}';
    return '\\' + c;
  });
}

// Preserve intentionally empty paragraphs on re-import without interpreting
// existing blank lines (TeX paragraph separators) as manuscript content.
const emptyLine = '%<paperalong:empty>';
const markEmpty = (text: string) => (text.trim() ? text : text + emptyLine);
// Leading source indentation in imported TeX belongs to the source, outside
// editable offsets. New manuscripts can instead keep user-entered spaces.
const spacingMarker = '%<paperalong:preserve-spaces>';
export const texHeader = '% !TeX program = xelatex\n' + spacingMarker;
export const texParagraph = (text: string) => markEmpty(escapeTex(text));

function closing(text: string, start: number, left: string, right: string) {
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    if (text.startsWith(right, i) && --depth === 0) return i + right.length;
    if (text[i] === '\\') i++;
    else if (left !== right && text.startsWith(left, i)) depth++;
  }
  return -1;
}

function parseInline(b: Block) {
  const text = b.text;
  for (let i = 0; i < text.length; ) {
    if (!special.test(text[i])) {
      i++;
      continue;
    }
    let end = i + 1,
      type: Guard['type'] = 'command',
      formula: string | undefined;
    const begin = text.slice(i).match(/^(?:\${1,2}|\\[[(])/u)?.[0];
    if (begin) {
      const last = begin === '\\(' ? '\\)' : begin === '\\[' ? '\\]' : begin;
      end = closing(text, i + begin.length, begin, last);
      if (end < 0) {
        b.readonly = unsafe;
        b.guards.push({ start: i, end: text.length, label: text.slice(i), type: 'command' });
        return;
      }
      formula = text.slice(i + begin.length, end - last.length);
      type = 'math';
    } else if (text[i] === '\\') {
      const command = text.slice(i).match(/^\\(?:[a-zA-Z@]+\*?|.)/u)?.[0] || '\\';
      end = i + command.length;
      if (/cite|ref|label/u.test(command)) type = 'cite';
      while (text[end] === '{' || text[end] === '[') {
        const l = text[end];
        end = closing(text, end + 1, l, l === '{' ? '}' : ']');
        if (end < 0) {
          b.readonly = unsafe;
          b.guards.push({ start: i, end: text.length, label: text.slice(i), type: 'command' });
          return;
        }
      }
    } else if (text[i] === '%') end = text.length;
    else if (text[i] === '{') {
      end = closing(text, i + 1, '{', '}');
      if (end < 0) {
        b.readonly = unsafe;
        b.guards.push({ start: i, end: text.length, label: text.slice(i), type: 'command' });
        return;
      }
    } else if (text[i] === '}') {
      b.readonly = unsafe;
      return;
    }
    b.guards.push({ start: i, end, label: text.slice(i, end), type, formula });
    i = end;
  }
}

export function readTex(name: string, bytes: Uint8Array): DocumentFile {
  openable(name, bytes.length);
  let source: string;
  try {
    source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error('请选择 UTF-8 的 LaTeX 源文件。');
  }
  if (source.includes('\0')) throw new Error('请选择 UTF-8 的 LaTeX 源文件。');
  const hasDocument = /\\begin\{document\}/u.test(source);
  const keepSpaces = source.split(/\r\n?|\n/u, 2)[1] === spacingMarker;
  let active = !hasDocument,
    skipUntil = '';
  const eol = source.match(/\r\n?|\n/)?.[0] ?? '\n';
  const lines = new Map<string, { offset: number; width: number; end: number }>();
  const blocks: Block[] = [];
  let preambleTitle: Block | undefined;
  for (const line of source.matchAll(/[^\r\n]+/gu)) {
    const raw = line[0],
      trimmed = raw.replace(/^\uFEFF/u, '').trim();
    const empty = trimmed === emptyLine;
    if (!trimmed || (!empty && trimmed.startsWith('%'))) continue;
    const end = line.index + raw.length;
    if (skipUntil) {
      if (trimmed.includes(skipUntil)) skipUntil = '';
      continue;
    }
    if (trimmed.startsWith('\\end{document}')) break;
    if (trimmed.startsWith('\\begin{document}')) {
      active = true;
      if (preambleTitle && /^\\begin\{document\}\s*(?:%.*)?$/u.test(trimmed)) {
        lines.get(preambleTitle.id)!.end = end;
        preambleTitle.noInsert = false;
      }
      continue;
    }
    if (
      active &&
      preambleTitle &&
      blocks.at(-1) === preambleTitle &&
      /^\\maketitle\s*(?:%.*)?$/u.test(trimmed)
    ) {
      lines.get(preambleTitle.id)!.end = end;
    }
    const heading =
      trimmed.match(
        /^\\(title|chapter|section|subsection|subsubsection)\*?\{()\}%<paperalong:empty>/u,
      ) ?? trimmed.match(/^\\(title|chapter|section|subsection|subsubsection)\*?\{(.+)\}\s*(?:%.*)?$/u);
    if (!active && heading?.[1] !== 'title') continue;
    const env = trimmed.match(/^\\begin\{([^}]+)\}/u)?.[1];
    if (env) {
      if (
        !['abstract', 'document', 'center', 'itemize', 'enumerate', 'quote'].includes(env) &&
        !trimmed.includes('\\end{' + env + '}')
      )
        skipUntil = '\\end{' + env + '}';
      continue;
    }
    if (
      /^\\(?:end\{|maketitle|tableofcontents|bibliography|label\{|input\{|include\{|newcommand|documentclass|usepackage)/u.test(
        trimmed,
      )
    )
      continue;
    const literal = keepSpaces && !heading;
    const text = literal
      ? empty
        ? raw.slice(0, raw.indexOf(emptyLine))
        : raw
      : (heading?.[2] ?? (empty ? '' : trimmed));
    const offset = literal
      ? line.index
      : line.index + raw.indexOf(trimmed) + (heading ? trimmed.indexOf('{') + 1 : 0);
    const kind = heading
      ? heading[1] === 'title'
        ? 'title'
        : heading[1].startsWith('sub')
          ? 'subheading'
          : 'heading'
      : 'prose';
    const b: Block = { id: 'tex-' + offset, kind, text, guards: [], latex: true };
    parseInline(b);
    if (b.readonly && /^(\\\[|\$\$)/u.test(text)) skipUntil = text.startsWith('$$') ? '$$' : '\\]';
    // An omitted environment, comment or command between visible lines must
    // never silently disappear when the user deletes a paragraph boundary.
    const previous = blocks.at(-1);
    if (
      previous &&
      (previous.kind !== 'prose' ||
        kind !== 'prose' ||
        source.slice(lines.get(previous.id)!.end, offset).trim())
    )
      b.noMergeBefore = true;
    blocks.push(b);
    // Heading ranges include the closing brace, so the marker belongs to
    // the replacement even though it sits outside the command argument.
    const width = empty && literal ? raw.length : (text.length || emptyLine.length) + (heading ? 1 : 0);
    lines.set(b.id, { offset, width, end });
    if (!active) {
      b.noInsert = true;
      preambleTitle = b;
    }
  }
  if (!blocks.length) throw new Error('未找到可读文字，请打开有正文的单个 .tex 文件。');
  return {
    name,
    format: 'tex',
    blocks,
    export(current) {
      let cursor = 0,
        boundary = 0,
        index = 0;
      const parts: string[] = [];
      for (const original of blocks) {
        const line = lines.get(original.id)!;
        const b = current[index];
        if (b?.id !== original.id) {
          if (!boundary || original.noMergeBefore || original.readonly || original.guards.length)
            throw Error('无法安全合并 LaTeX 结构。');
          // Remove the preceding separator and this line together. In
          // particular, do not insert a paragraph break into wrapped prose.
          parts.push(source.slice(cursor, boundary));
          cursor = boundary = line.end;
          continue;
        }
        index++;
        boundary = line.end;
        if (original.text !== b.text) {
          let end = 0;
          for (const g of [...b.guards, { start: b.text.length, end: b.text.length }]) {
            if (special.test(b.text.slice(end, g.start)))
              throw new Error('新文字包含 LaTeX 特殊符号，请改用普通文字。');
            end = g.end;
          }
          const value =
            original.kind === 'prose' ? markEmpty(b.text) : b.text + '}' + (b.text ? '' : emptyLine);
          parts.push(source.slice(cursor, line.offset), value);
          cursor = line.offset + line.width;
        }
        // Insert after the complete physical source line, including trailing
        // comments, or after \maketitle for a title in the preamble.
        while (current[index] && !lines.has(current[index].id)) {
          if (cursor > boundary || original.noInsert) throw Error('无法在此处写入内容。');
          parts.push(source.slice(cursor, boundary), eol, eol, texParagraph(current[index++].text));
          cursor = boundary;
          if (current[index] && lines.has(current[index].id)) parts.push(eol);
        }
      }
      if (index !== current.length) throw Error('无法在此处写入内容。');
      return new TextEncoder().encode(parts.join('') + source.slice(cursor));
    },
  };
}
