import assert from 'node:assert/strict';
import { strFromU8, unzipSync } from 'fflate';
import { manuscriptFixture } from './appearance.mjs';

async function select(line, start, end = start) {
  await line.evaluate(
    (el, [a, b]) => {
      const t = el.querySelector('[data-start]').firstChild;
      el.closest('.manuscript').focus({ preventScroll: true });
      getSelection().setBaseAndExtent(t, a, t, b);
    },
    [start, end],
  );
}

export async function checkFormatting({ load, button, download, capture, requests }) {
  const p = await load();
  const count = requests.length;
  const hit = (name) => button(p, name).click();
  const file = await manuscriptFixture();
  const upload = async (name, buffer) => {
    await p.locator('#open-file').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
    await p.getByText(name, { exact: true }).waitFor();
    await p.locator('.word-sheet').first().waitFor();
  };
  await upload('格式示例.docx', file);
  const lines = p.locator('article .line');
  const prose = lines.nth(2);
  const bar = p.getByRole('group', { name: 'Word 格式' });
  await select(prose, 1);
  await bar.locator('.wf-font').filter({ hasText: '宋体' }).waitFor();
  assert.match(await button(bar, '字体').textContent(), /宋体/);
  assert.match(await button(bar, '字号').textContent(), /小四.*12/);
  await capture(p, 'word-tools');
  await select(prose, 0, 5);
  await p.locator('.selection-tools').waitFor();
  const original = await p.evaluate(() => getSelection().toString());
  await hit('字体');
  await hit('黑体');
  await hit('字号');
  await hit('三号16磅');
  await hit('加粗');
  const span = prose.locator('[data-start="0"]');
  assert.equal(await span.textContent(), original);
  const appearance = (el) => [el.style.fontFamily, el.style.fontSize, getComputedStyle(el).fontWeight];
  let [family, size, weight] = await span.evaluate(appearance);
  assert.match(family, /黑体/);
  assert.equal(size, '16pt');
  assert.equal(weight, '700');
  assert.equal(await p.evaluate(() => getSelection().toString()), original);
  await p.keyboard.press('Control+i');
  assert.equal(await span.evaluate((el) => el.style.fontStyle), 'italic');
  await hit('撤销');
  assert.equal(await span.evaluate((el) => el.style.fontStyle), 'normal');
  await hit('重做');
  assert.equal(await span.evaluate((el) => el.style.fontStyle), 'italic');
  await hit('行距和缩进');
  await hit('1.5 倍');
  await hit('居中');
  assert.equal(await prose.evaluate((el) => el.style.textAlign), 'center');
  assert.ok(Math.abs(Number(await prose.evaluate((el) => el.style.lineHeight)) - 1.8) < 0.001);
  await select(lines.nth(6), 2);
  await p.keyboard.press('Control+b');
  await p.keyboard.insertText('核对');
  assert.equal(
    await lines
      .nth(6)
      .getByText('核对', { exact: true })
      .evaluate((el) => getComputedStyle(el).fontWeight),
    '700',
  );
  await hit('表格');
  await hit('2 行 3 列');
  const cells = p.locator('.manuscript td');
  assert.equal(await cells.count(), 6);
  await p.keyboard.insertText('研究组');
  await p.keyboard.press('Tab');
  await p.keyboard.insertText('样本量');
  assert.equal(await cells.nth(0).textContent(), '研究组');
  assert.equal(await cells.nth(1).textContent(), '样本量');
  await hit('表格');
  await hit('三线表');
  await hit('表格');
  await hit('单元格底色 #DDEBF7');
  assert.equal(await cells.nth(1).evaluate((el) => el.style.backgroundColor), 'rgb(221, 235, 247)');
  await hit('表格');
  await p.getByLabel('行数', { exact: true }).fill('3');
  await hit('调整行列');
  assert.equal(await cells.count(), 9);
  assert.equal(await cells.nth(1).textContent(), '样本量');
  await hit('撤销');
  assert.equal(await cells.count(), 6);
  await hit('重做');
  assert.equal(await cells.count(), 9);
  const saved = await download(p, '保存私人工作稿');
  const docx = await download(p, '下载 Word 副本');
  const xml = strFromU8(unzipSync(new Uint8Array(docx))['word/document.xml']);
  assert.match(xml, /黑体/);
  assert.match(xml, /样本量/);
  assert.match(xml, /DDEBF7/);
  await upload('导出复核.docx', docx);
  [family, size, weight] = await span.evaluate(appearance);
  assert.match(family, /黑体/);
  assert.equal(size, '16pt');
  assert.equal(weight, '700');
  assert.equal(await cells.count(), 9);
  assert.equal(await cells.nth(1).textContent(), '样本量');
  const phone = await load(true);
  await phone
    .locator('#open-file')
    .setInputFiles({ name: '手机接续.paperalong', mimeType: 'application/octet-stream', buffer: saved });
  // The bundled sample already has 16 cells while the workspace loads.
  // Wait for the actual restored table, not a position shared by both files.
  const restored = phone.locator('.manuscript td');
  await restored.nth(1).getByText('样本量', { exact: true }).waitFor();
  assert.equal(await restored.count(), 9);
  const sample = phone.locator('article .line').nth(2);
  assert.equal(await sample.locator('[data-start="0"]').evaluate((el) => el.style.fontSize), '16pt');
  await select(sample, 0, 5);
  await phone.locator('.touch-tools').waitFor();
  await button(phone, '字号').tap();
  await button(phone, '五号10.5磅').tap();
  assert.equal(await sample.locator('[data-start="0"]').evaluate((el) => el.style.fontSize), '10.5pt');
  for (const width of [320, 360, 390, 420, 500, 700, 800, 820, 922]) {
    await phone.setViewportSize({ width, height: 800 });
    assert.ok(
      await phone.locator('.wf-bar').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      'format bar width ' + width,
    );
  }
  await phone.setViewportSize({ width: 390, height: 844 });
  await sample.click();
  await select(sample, 1);
  await phone.locator('.wf-size').filter({ hasText: '10.5' }).waitFor();
  const label = phone.locator('.wf-size span');
  assert.ok(
    await label.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    'the complete Chinese size and point value fit',
  );
  assert.equal(requests.length, count);
  await phone.close();
  await p.close();
  console.log(
    '✓ fonts, sizes, paragraph spacing, shortcuts, tables, undo, DOCX and mobile workspace round trip',
  );
}
