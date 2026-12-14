import { paragraphs, type DocumentFile } from './model.ts';
import { escapeTex, readTex, texHeader, texParagraph } from './tex.ts';

// The title is the first editable paragraph, even in an otherwise empty
// manuscript. No sample sentences or hidden placeholders enter the source.
export async function createDocument(
  name: string,
  format: DocumentFile['format'],
  text = '',
): Promise<DocumentFile> {
  const title = name.trim();
  if (!title || title.length > 200 || /[\r\n\u2028\u2029]/u.test(title))
    throw Error('请输入 1 至 200 字的论文标题。');
  paragraphs(title);
  const body = paragraphs(text).map((b) => b.text);
  const filename = title.replace(/[/\\:*?"<>|]/gu, '_') + '.' + format;
  if (format === 'docx') {
    const { createWord } = await import('./word.ts');
    return createWord(filename, [title, ...body]);
  }
  const source = [
    texHeader,
    '\\documentclass[UTF8]{ctexart}',
    '\\title{' + escapeTex(title) + '}',
    '\\date{}',
    '\\begin{document}',
    '\\maketitle',
    '',
    ...body.map((line) => texParagraph(line) + '\n'),
    '\\end{document}',
    '',
  ].join('\n');
  return readTex(filename, new TextEncoder().encode(source));
}
