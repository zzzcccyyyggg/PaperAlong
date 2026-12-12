import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

export async function manuscriptFixture() {
  const parts = unzipSync(await readFile(new URL('../public/canopy.docx', import.meta.url)));
  const line = (text, kind = 'text', split = false) => {
    const title = kind === 'title',
      heading = kind === 'heading';
    const props =
      (title
        ? '<w:jc w:val="center"/>'
        : heading
          ? '<w:jc w:val="left"/>'
          : '<w:ind w:firstLineChars="200"/><w:jc w:val="both"/>') +
      (split ? '<w:pageBreakBefore/>' : '');
    const style =
      '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="' +
      (title || heading ? '黑体' : '宋体') +
      '"/><w:color w:val="000000"/><w:sz w:val="' +
      (title ? 36 : heading ? 28 : 24) +
      '"/>' +
      (title || heading ? '<w:b/>' : '');
    return (
      '<w:p><w:pPr>' +
      props +
      '<w:spacing w:before="' +
      (heading ? 180 : 0) +
      '" w:after="' +
      (title ? 200 : 60) +
      '" w:line="420" w:lineRule="exact"/></w:pPr><w:r><w:rPr>' +
      style +
      '</w:rPr><w:t>' +
      text +
      '</w:t></w:r></w:p>'
    );
  };
  const source = [
    line('城市街道绿荫与步行热舒适度研究', 'title'),
    line('摘要', 'heading'),
    line(
      '夏季的步行体验不仅取决于气温，还受到树荫、风速和街道形态的影响。本文以城市街道为研究对象，讨论如何结合微气候监测与现场问卷，描述行人在不同遮荫条件下的热感受。',
    ),
    line('关键词：街道绿荫；步行环境；热舒适度'),
    line('1  引言', 'heading'),
    line(
      '夏季午后，行人常选择有树荫的一侧通行。相邻路段的气温即使接近，行人所受的太阳辐射也可能显著不同。',
    ),
    line(
      '为了考察这一差异，本文以步行路线为单位记录街道两侧的遮荫情况，并将观测地点与问卷位置一一对应。',
    ),
    line('2  研究方法', 'heading'),
    line('2.1  现场观测', 'heading'),
    line(
      '在相同时间窗内沿预设路线步行，分别记录有树荫与无遮挡位置的气温、相对湿度和风速。记录时避开车辆临时停靠和施工造成的干扰。',
    ),
    line('2.2  问卷设计', 'heading'),
    line('请受访者回顾刚刚走过的路线，分别评价热感受和步行舒适度。本文仅作排版演示。'),
    line('3  讨论', 'heading', true),
    line('对观测结果的解释需考虑建筑物投影和人群差异。'),
  ].join('');
  parts['word/document.xml'] = strToU8(
    strFromU8(parts['word/document.xml']).replace(
      /<w:body>.*<\/w:body>/su,
      '<w:body>' +
        source +
        '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body>',
    ),
  );
  return Buffer.from(zipSync(parts));
}

export async function checkAppearance({ load, button, capture }) {
  const p = await load();
  await p
    .locator('#open-file')
    .setInputFiles({
      name: '街道热环境研究.docx',
      mimeType: 'application/octet-stream',
      buffer: await manuscriptFixture(),
    });
  await p.getByText('街道热环境研究.docx').waitFor();
  const sheets = p.locator('.word-sheet');
  const lines = p.locator('.manuscript .line');
  await sheets.first().waitFor();
  assert.equal(await sheets.count(), 2);
  const page = await sheets.first().boundingBox();
  const next = await sheets.nth(1).boundingBox();
  const scale = page.width / (11906 / 15);
  assert.ok(Math.abs(page.height / page.width - 16838 / 11906) < 0.004);
  const heading = await lines.first().boundingBox();
  assert.ok(Math.abs((heading.x - page.x) / scale - 96) < 2);
  assert.ok(Math.abs((heading.y - page.y) / scale - 96) < 2);
  assert.ok((await lines.nth(12).boundingBox()).y > next.y);
  assert.deepEqual(
    await lines.first().evaluate((el) => {
      const s = getComputedStyle(el.querySelector('span'));
      return [s.fontSize, s.fontWeight, s.color, getComputedStyle(el).textAlign];
    }),
    ['24px', '700', 'rgb(0, 0, 0)', 'center'],
  );
  const sample = lines.nth(2);
  const start = await sample.textContent();
  const style = await sample.evaluate((el) => {
    const s = getComputedStyle(el);
    return [s.fontSize, s.lineHeight, s.textIndent, s.fontFamily];
  });
  assert.deepEqual(style.slice(0, 3), ['16px', '28px', '32px']);
  assert.match(style[3], /Times New Roman/);
  assert.match(style[3], /宋体/);
  await capture(p, 'paper-original');
  await sample.click();
  await sample.evaluate((el) => getSelection().collapse(el.firstChild.firstChild, 2));
  await button(p, '打草稿').click();
  await p.getByLabel('草稿内容').fill('午后');
  await button(p, '添加到正文').click();
  assert.equal(await sample.textContent(), start.slice(0, 2) + '午后' + start.slice(2));
  assert.equal(await sheets.count(), 2);
  await button(p, '撤销').click();
  assert.equal(await sample.textContent(), start);
  await p.close();
  console.log(
    '✓ original DOCX paper, margins, type, line spacing, manual breaks and insertion at the caret',
  );
}
