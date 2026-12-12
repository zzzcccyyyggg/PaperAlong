import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { readWord } from '../src/document/word.ts';

const sample = readFileSync('public/canopy.docx');
function fixture(body: string) {
  const files = unzipSync(sample);
  const document = 'word/document.xml';
  files[document] = strToU8(
    strFromU8(files[document]).replace(/<w:body>[\s\S]*<\/w:body>/u, '<w:body>' + body + '</w:body>'),
  );
  return readWord('layout.docx', zipSync(files, { level: 0 }));
}

test('A4 dimensions, repeating text, dynamic page fields and inherited table styles survive projection', () => {
  const file = readWord('canopy.docx', sample);
  const { blocks, pages, tables } = file.wordLayout!;
  assert.deepEqual(
    [...blocks.keys()],
    file.blocks.map((b) => b.id),
  );
  const [page] = pages;
  assert.equal(page.width, 595.3);
  assert.equal(page.height, 841.9);
  assert.equal(page.left, 73.7);
  assert.equal(page.headerTop, 36);
  assert.match(page.header!, /城市环境研究/);
  assert.equal(page.footer, '{page}');
  assert.ok(file.export(file.blocks, false) === sample);
  const table = tables.get(1)!;
  assert.deepEqual(table.columns, [25, 25, 25, 25]);
  assert.equal(table.cells[0][0].style.backgroundColor, '#E4F0E8');
  assert.equal(table.cells[0][0].style.borderTop, '0.5pt solid #000000');
});

test('layout-only paragraphs, page breaks and section boundaries do not change editable identities', () => {
  const file = fixture(
    '<w:p><w:pPr><w:spacing w:after="60"/></w:pPr><w:r><w:t>A</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:spacing w:before="20" w:line="360" w:lineRule="exact" w:after="40"/></w:pPr></w:p>' +
      '<w:p><w:pPr><w:spacing w:before="0"/></w:pPr><w:r><w:t>B</w:t></w:r></w:p>' +
      '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' +
      '<w:p><w:r><w:t>C</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>D</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId9"/><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr><w:r><w:t>E</w:t><w:br w:type="page"/><w:t>F</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>G</w:t><w:br w:type="page"/></w:r></w:p>' +
      '<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgMar w:left="720" w:right="720" w:top="900" w:bottom="900"/><w:pgNumType w:start="5"/><w:titlePg/></w:sectPr>',
  );
  const { blocks, pages } = file.wordLayout!;
  assert.deepEqual(
    file.blocks.map((b) => b.text),
    ['A', 'B', 'C', 'D', 'E\fF', 'G\f'],
  );
  assert.equal(blocks.size, file.blocks.length);
  const [a, b, c, d, e, f] = file.blocks.map((p) => blocks.get(p.id)!);
  assert.equal(a.breakBefore, false);
  // A already contributes 3 pt, covering the 1 pt margin of the spacer.
  assert.equal(b.blankBefore, 18 + 2);
  assert.equal(c.breakBefore, true);
  assert.equal(d.breakBefore, true);
  assert.deepEqual(e.breakOffsets, [1]);
  assert.equal(e.section, 0);
  assert.equal(f.section, 1);
  assert.equal(f.breakBefore, true);
  assert.equal(f.breakAfter, true);
  assert.equal(pages[0].width, 612);
  assert.equal(pages[1].width, 792);
  assert.equal(pages[1].height, 612);
  assert.equal(pages[1].left, 36);
  assert.equal(pages[1].top, 45);
  assert.equal(pages[1].header, pages[0].header);
  assert.equal(pages[1].firstHeader, '');
  assert.equal(pages[1].numberStart, 5);
});

test('table projection respects grid spans, vertical merges, borders, padding and bounded colors', () => {
  const cell = (pr: string, text = '') =>
    '<w:tc><w:tcPr>' + pr + '</w:tcPr><w:p><w:r><w:t>' + text + '</w:t></w:r></w:p></w:tc>';
  const file = fixture(
    '<w:tbl><w:tblPr><w:tblW w:type="pct" w:w="4500"/><w:jc w:val="center"/>' +
      '<w:tblBorders><w:top w:val="single" w:sz="8" w:color="234567"/><w:insideH w:val="dotted" w:sz="4"/></w:tblBorders></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="1000"/><w:gridCol w:w="1500"/><w:gridCol w:w="2500"/></w:tblGrid>' +
      '<w:tr>' +
      cell('<w:vMerge w:val="restart"/><w:vAlign w:val="center"/>', 'A') +
      cell(
        '<w:gridSpan w:val="2"/><w:tcMar><w:left w:w="180" w:type="dxa"/></w:tcMar><w:shd w:fill="ffeff0"/>',
        'B',
      ) +
      '</w:tr><w:tr>' +
      cell('<w:vMerge/>') +
      cell('<w:shd w:fill="url(untrusted)"/>', 'C') +
      cell('', 'D') +
      '</w:tr></w:tbl><w:sectPr/>',
  );
  const { cells, columns, style } = file.wordLayout!.tables.get(1)!;
  assert.equal(style.width, '90%');
  assert.equal(style.marginLeft, 'auto');
  assert.deepEqual(columns, [20, 30, 50]);
  assert.equal(cells[0][0].rowSpan, 2);
  assert.equal(cells[0][0].style.verticalAlign, 'middle');
  assert.equal(cells[1][0].rowSpan, 0);
  assert.equal(cells[0][1].colSpan, 2);
  assert.equal(cells[0][1].style.paddingLeft, '9pt');
  assert.equal(cells[0][1].style.backgroundColor, '#ffeff0');
  assert.equal(cells[0][1].style.borderTop, '1pt solid #234567');
  assert.doesNotMatch(JSON.stringify(cells), /url|untrusted/);
});
