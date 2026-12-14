// Test the file: distribution with no web server or network connection.
import assert from 'node:assert/strict';
import { selectLine } from './selection.mjs';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { pdfFixture } from './pdf-fixture.mjs';

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({
    viewport: { width: 360, height: 740 },
    hasTouch: true,
    isMobile: true,
    offline: true,
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (/^https?:/.test(r.url())) errors.push('unexpected network request');
  });
  // Generate a native PDF with an embedded font and two physical pages.
  await page.setContent(
    '<meta charset="UTF-8"><p style="break-after:page">Shade and comfort.</p><p>第二页记录了城市热环境。</p>',
  );
  const paper = await page.pdf();
  await page.goto(pathToFileURL('portable/PaperAlong.html').href);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('和 AI 讨论').tap();
  await button('参考文献').tap();
  const input = page.getByLabel('选择文献文件');
  const pdf = (name, buffer) => ({ name, mimeType: 'application/pdf', buffer });
  await input.setInputFiles([
    pdf('local.pdf', pdfFixture()),
    pdf('sample.pdf', paper),
    pdf('empty.pdf', pdfFixture('', '')),
  ]);
  await page.getByText(/扫描件请先做 OCR/).waitFor();
  const dialog = page.getByRole('dialog');
  assert.ok(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
  assert.equal(await page.locator('.part').count(), 4);
  await page.getByLabel('local.pdf · 第 1 页').check();
  await page.getByLabel('搜索文献').fill('热环境');
  await page.getByLabel('sample.pdf · 第 2 页').check();
  await button('预览已选 2 / 3').tap();
  assert.equal(await page.locator('.part').count(), 2);
  await button('附到本轮').tap();
  assert.ok(await page.locator('.clip-bar').isVisible());
  await button('关闭侧栏').tap();
  page.on('dialog', (d) => d.accept());
  await page
    .locator('#open-file')
    .setInputFiles({ name: '文稿.tex', mimeType: 'text/plain', buffer: Buffer.from('结论 $x$。') });
  await page.getByText('文稿.tex').waitFor();
  await selectLine(page.locator('.prose').first());
  await button('编辑').tap();
  assert.equal(await page.getByLabel('修改文字').inputValue(), '结论 ⟦1⟧。');
  assert.ok(
    await page.evaluate(
      async () => (await document.fonts.load('17px "Noto Sans Math"', '⟦1⟧')).length > 0,
    ),
  );
  await page.getByLabel('修改文字').fill('示例结论 ⟦1⟧。');
  await button('收起').tap();
  await button('续写').tap();
  assert.equal(await page.getByLabel('修改文字').inputValue(), '示例结论 ⟦1⟧。');
  await button('应用修改').tap();
  assert.match(await page.locator('.prose').first().innerText(), /示例结论/);

  // Older mobile webviews can lack Intl.Segmenter. The embedded Word
  // document must still load, with a single backspace per visible character.
  await page.addInitScript(() => Object.defineProperty(Intl, 'Segmenter', { value: undefined }));
  await page.reload();
  const prose = page.locator('.manuscript .prose').first();
  await selectLine(prose);
  await page.keyboard.insertText('原文e\u0301👩🏽‍🔬');
  assert.equal(await prose.textContent(), '原文e\u0301👩🏽‍🔬');
  await page.keyboard.press('Backspace');
  assert.equal(await prose.textContent(), '原文e\u0301');
  await page.keyboard.press('Backspace');
  assert.equal(await prose.textContent(), '原文');
  assert.deepEqual(errors, []);
  console.log('✓ offline HTML: PDF references, Word editing without Intl.Segmenter, no HTTP requests');
} finally {
  await browser.close();
}
