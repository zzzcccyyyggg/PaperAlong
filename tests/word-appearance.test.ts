import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { readWord } from '../src/document/word.ts';
import { Manuscript, targetFor, type Block } from '../src/document/model.ts';
import { openSession, saveSession } from '../src/workspace/session.ts';
import { Discussions } from '../src/workspace/discussions.ts';

function fixture(body: string, styles = '') {
  const files = unzipSync(readFileSync(new URL('../public/canopy.docx', import.meta.url)));
  const replace = (file: string, pattern: RegExp, value: string) => {
    files[file] = strToU8(strFromU8(files[file]).replace(pattern, value));
  };
  replace('word/document.xml', /<w:body>.*<w:sectPr/s, '<w:body>' + body + '<w:sectPr');
  replace('word/styles.xml', /<\/w:styles>/, styles + '</w:styles>');
  return zipSync(files, { level: 0 });
}

const appearance = (block: Block) => ({ alignment: block.alignment, word: block.word });

test('Word typography uses theme fonts and cascades inherited spacing, indents and individual run overrides', () => {
  const bytes = fixture(
    '<w:p><w:pPr><w:pStyle w:val="Research"/><w:ind w:right="360" w:firstLineChars="200"/></w:pPr>' +
      '<w:r><w:t>研究</w:t></w:r><w:r><w:rPr><w:b w:val="0"/><w:sz w:val="24"/><w:spacing w:val="10"/>' +
      '<w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi" w:eastAsia="楷体"/>' +
      '<w:highlight w:val="yellow"/><w:color w:val="EE0033"/></w:rPr><w:t>Phase</w:t></w:r>' +
      '<w:r><w:rPr><w:shd w:fill="00FFAA"/></w:rPr><w:t>线</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:spacing w:line="420" w:lineRule="atLeast"/><w:ind w:leftChars="100" w:hanging="160"/></w:pPr>' +
      '<w:r><w:t>结果</w:t></w:r></w:p>',
    '<w:style w:type="paragraph" w:styleId="Research"><w:basedOn w:val="Normal"/>' +
      '<w:pPr><w:spacing w:before="240" w:after="100" w:line="400" w:lineRule="exact"/>' +
      '<w:shd w:fill="EEEEEE"/><w:ind w:left="480"/><w:jc w:val="both"/></w:pPr>' +
      '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="仿宋"/>' +
      '<w:b/><w:sz w:val="32"/><w:color w:val="2255BB"/></w:rPr></w:style>',
  );
  const file = readWord('types.docx', bytes);
  const [first, second] = file.blocks;
  assert.equal(file.export(file.blocks, false), bytes);
  assert.equal(first.alignment, 'justify');
  const p = first.word!;
  assert.equal(p.leftPt, 24);
  assert.equal(p.rightPt, 18);
  assert.equal(p.firstLineEm, 2);
  assert.equal(p.beforePt, 12);
  assert.equal(p.afterPt, 5);
  assert.equal(p.lineRule, 'exact');
  assert.equal(p.linePt, 20);
  assert.equal(p.shading, '#EEEEEE');
  assert.deepEqual(
    p.runs.map((r) => [r.start, r.end, r.font, r.eastAsia, r.sizePt, r.bold, r.color, r.background]),
    [
      [0, 2, 'Times New Roman', '仿宋', 16, true, '#2255BB', undefined],
      [2, 7, 'Cambria', '楷体', 12, false, '#EE0033', '#FFFF00'],
      [7, 8, 'Times New Roman', '仿宋', 16, true, '#2255BB', '#00FFAA'],
    ],
  );
  assert.equal(p.runs[1].spacingPt, 0.5);
  assert.equal(second.word!.lineRule, 'atLeast');
  assert.equal(second.word!.linePt, 21);
  assert.equal(second.word!.leftEm, 1);
  assert.equal(second.word!.firstLinePt, -8);
  const book = new Manuscript(file);
  const edit = book.apply(targetFor(first, 2, 7), 'A');
  assert.deepEqual(
    edit.word!.runs.map((r) => [r.start, r.end, r.color]),
    [
      [0, 2, '#2255BB'],
      [2, 3, '#EE0033'],
      [3, 4, '#2255BB'],
    ],
  );
  for (const tracked of [false, true])
    assert.deepEqual(readWord('result.docx', book.export(tracked)).blocks[0].word, edit.word);
});

test('typing, splitting and reopening keep body styles without carrying title formatting into new text', async () => {
  const file = readWord(
    'letter.docx',
    fixture(
      '<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:rPr><w:sz w:val="56"/></w:rPr><w:t>题名</w:t></w:r></w:p>' +
        '<w:p><w:pPr><w:ind w:firstLine="240"/><w:spacing w:line="360" w:lineRule="auto"/><w:jc w:val="right"/></w:pPr>' +
        '<w:r><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:eastAsia="黑体"/><w:sz w:val="26"/><w:color w:val="113355"/></w:rPr>' +
        '<w:t>研究过程</w:t></w:r></w:p>',
    ),
  );
  const book = new Manuscript(file);
  const [title, body] = book.blocks;
  const intro = book.insertAfter(title, '引言');
  assert.equal(title.word!.sizePt, 28);
  assert.equal(intro.word!.sizePt, 11);
  const { block } = book.replaceRange(body, 2, body, 2, '\n');
  assert.equal(block.word!.line, 1.5);
  assert.equal(block.word!.firstLinePt, 12);
  assert.equal(block.word!.sizePt, 13);
  assert.equal(block.word!.eastAsia, '黑体');
  assert.equal(block.alignment, 'right');
  book.replaceRange(block, 0, block, 0, '具体');
  const saved = saveSession({ book, notes: [], discussions: new Discussions() });
  const { book: restored } = await openSession('letter.paperalong', saved);
  assert.deepEqual(restored.blocks.map(appearance), book.blocks.map(appearance));
  for (const tracked of [false, true]) {
    const reopened = readWord('result.docx', restored.export(tracked));
    assert.deepEqual(reopened.blocks.map(appearance), book.blocks.map(appearance));
  }
});

test('drawing dimensions belong to each occurrence of the same image, with oversized geometry ignored', () => {
  const image = (cx: number) =>
    '<w:r><w:drawing><wp:inline><wp:extent cx="' +
    cx +
    '" cy="914400"/>' +
    '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
    '<a:graphicData><a:blip r:embed="illustration"/></a:graphicData></a:graphic>' +
    '</wp:inline></w:drawing></w:r>';
  const files = unzipSync(
    fixture('<w:p>' + image(914400) + image(1828800) + image(999999999) + '</w:p>'),
  );
  const rels = 'word/_rels/document.xml.rels';
  files[rels] = strToU8(
    strFromU8(files[rels]).replace(
      '</Relationships>',
      '<Relationship Id="illustration" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/photo.png"/></Relationships>',
    ),
  );
  const types = '[Content_Types].xml';
  files[types] = strToU8(
    strFromU8(files[types]).replace(
      '</Types>',
      '<Override PartName="/word/media/photo.png" ContentType="image/png"/></Types>',
    ),
  );
  files['word/media/photo.png'] = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAuMB9Wi2HXYAAAAASUVORK5CYII=',
    'base64',
  );
  const file = readWord('photo.docx', zipSync(files, { level: 0 }));
  const pictures = file.blocks[0].guards.map((g) => g.picture!);
  assert.deepEqual(
    pictures.map((p) => [p.widthPt, p.heightPt]),
    [
      [72, 72],
      [144, 72],
      [undefined, undefined],
    ],
  );
  assert.equal(pictures[0].bytes, pictures[1].bytes);
});
