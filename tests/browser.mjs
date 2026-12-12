import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { strFromU8, unzipSync } from 'fflate';

// End-to-end smoke test of the production build with a loopback model stub.
// No API key, private manuscript, or external model service is needed.
const requests = [],
  errors = [];
const fake = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const data = JSON.parse(raw);
  requests.push(data);
  const prompt = JSON.parse(data.messages.at(-1).content);
  const content =
    prompt.作者要求 === '讨论证据'
      ? '这项研究只能说明相关性。'
      : prompt.作者要求 === '再精简'
        ? '树荫与热舒适度相关。'
        : '这条街道的树荫与热舒适度呈正相关。';
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content } }] }));
});
fake.listen(0, '127.0.0.1');
await once(fake, 'listening');
let browser, app;
async function runHost(ai) {
  const child = spawn(process.execPath, ['server/start.mjs'], {
    env: {
      ...process.env,
      PORT: '0',
      PAPERALONG_CHAT_URL: ai ? 'http://127.0.0.1:' + fake.address().port + '/chat/completions' : '',
      PAPERALONG_MODEL: ai ? 'test-model' : '',
      PAPERALONG_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [buffer] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(8000) });
  const origin = buffer.toString().match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
  assert.ok(origin);
  return { origin, stop: () => child.kill() };
}
const button = (page, name) => page.getByRole('button', { name, exact: true });
async function load(mobile = false) {
  const p = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 940 },
    isMobile: mobile,
    hasTouch: mobile,
  });
  p.setDefaultTimeout(15000);
  p.on('pageerror', (err) => {
    console.error(err.message);
    errors.push(err.message);
  });
  p.on('dialog', (d) => d.accept());
  p.on('request', (r) => {
    if (r.url().startsWith('http') && !r.url().startsWith(app.origin + '/'))
      errors.push('Unexpected network request');
  });
  await p.goto(app.origin);
  await p.locator('.sections .active').waitFor({ state: 'attached' });
  await p.evaluate(() => document.fonts.ready);
  assert.equal(await p.evaluate(() => document.body.scrollWidth <= innerWidth), true);
  return p;
}
async function download(p, buttonName) {
  await button(p, '导出副本').click();
  const [file] = await Promise.all([p.waitForEvent('download'), button(p, buttonName).click()]);
  return readFile(await file.path());
}
async function capture(page, name) {
  if (process.env.PAPERALONG_SCREENSHOTS)
    await page.screenshot({ path: process.env.PAPERALONG_SCREENSHOTS + '/' + name + '.png' });
}
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
  app = await runHost(false);
  const desk = await load();
  await capture(desk, 'desktop');
  const sample = desk.locator('article .line').nth(4);
  const original = await sample.textContent();
  await button(desk, '逐处选择').click();
  await desk.locator('.choices input').first().uncheck();
  await button(desk, '确认选择').click();
  await button(desk, '应用修改').click();
  const revised = await sample.textContent();
  assert.ok(revised.startsWith('研究结果表明') && revised.endsWith('更高。'));
  await button(desk, '撤销').click();
  assert.equal(await sample.textContent(), original);
  await button(desk, '重做').click();
  assert.equal(await sample.textContent(), revised);
  await button(desk, '版式').click();
  await desk.locator('.native-page .docx-page').first().waitFor();
  await desk
    .locator('.native-page')
    .getByText(/行人报告/)
    .first()
    .waitFor({ state: 'attached' });
  await button(desk, '正文').click();
  const data = await download(desk, '下载带修订标记的 Word 副本');
  assert.match(strFromU8(unzipSync(new Uint8Array(data))['word/document.xml']), /w:delText/);
  await desk
    .locator('input[type=file]')
    .setInputFiles({ name: 'result.docx', mimeType: 'application/octet-stream', buffer: data });
  await desk.getByText('result.docx').waitFor();
  assert.equal(await sample.textContent(), revised);
  await desk
    .locator('article .line')
    .nth(3)
    .evaluate((p) => {
      const node = p.firstElementChild.firstChild;
      window.getSelection().setBaseAndExtent(node, 0, node, 4);
    });
  await desk.locator('.excerpt p').getByText('本研究选', { exact: true }).waitFor();
  assert.equal(await desk.evaluate(() => window.getSelection().toString()), '本研究选');
  await button(desk, '编辑').click();
  await desk.getByLabel('修改文字').fill('本次研究选');
  await desk.locator('article .inline-edit').waitFor();
  await capture(desk, 'inline');
  await desk.keyboard.press('Control+Enter');
  await desk.locator('.excerpt p').getByText('本次研究选', { exact: true }).waitFor();
  await desk.keyboard.press('F2');
  await desk.getByLabel('修改文字').fill('不应写入');
  await desk.keyboard.press('Escape');
  await desk.locator('.inline-edit').waitFor({ state: 'detached' });
  assert.match(await desk.locator('article .line').nth(3).textContent(), /^本次研究选取 12/);
  await button(desk, '记录').click();
  await desk.locator('.record-card').getByText('还原本段').click();
  assert.match(await desk.locator('article .line').nth(3).textContent(), /^本研究选取 12/);
  await button(desk, '撤销').click();
  assert.equal(await desk.locator('.records .record-card').count(), 1);
  await button(desk, 'AI 助手').click();
  await desk.locator('article').evaluate((el) => {
    const lines = el.querySelectorAll('.line');
    window
      .getSelection()
      .setBaseAndExtent(
        lines[3].firstElementChild.firstChild,
        1,
        lines[4].firstElementChild.firstChild,
        3,
      );
  });
  await desk.getByText('请在一个段落内划选文字').waitFor();
  assert.ok(await button(desk, '编辑').isDisabled());
  console.log(
    '✓ desktop: partial acceptance, undo, redo, native layout, tracked export, reopen and range edit',
  );
  await desk.close();

  const phone = await load(true);
  await capture(phone, 'phone');
  await button(phone, '和 AI 讨论').tap();
  await capture(phone, 'phone-review');
  await button(phone, '应用修改').tap();
  assert.equal(await phone.locator('.sidebar').isVisible(), false);
  await button(phone, '笔记').tap();
  await phone.getByPlaceholder('记下想法…').fill('确认相关性');
  await button(phone, '保存笔记').tap();
  await phone.locator('.note').getByText('确认相关性').waitFor();
  await button(phone, '关闭侧栏').tap();
  await button(phone, '取消选择').tap();
  await button(phone, '打开助手').tap();
  await phone.locator('.tab-row').getByText(/笔记/).tap();
  await phone.locator('.note button').first().tap();
  assert.match(await phone.locator('.highlight').first().textContent(), /报告/);
  await button(phone, '阅读设置').tap();
  await phone.getByTitle('调大').tap();
  await button(phone, '关闭').tap();
  assert.equal(
    await phone
      .locator('.prose')
      .first()
      .evaluate((e) => getComputedStyle(e).fontSize),
    '18px',
  );
  await button(phone, '展开目录').tap();
  await phone
    .locator('.sections')
    .getByText(/结果与分析/)
    .tap();
  await phone.locator('td').first().tap();
  await button(phone, '编辑').tap();
  await phone.getByLabel('修改文字').fill('树冠覆盖比例');
  await button(phone, '应用修改').tap();
  await button(phone, '和 AI 讨论').tap();
  await phone.getByLabel('给 AI 的要求').fill('等我核对统计口径');
  await button(phone, '关闭侧栏').tap();
  await button(phone, '导出副本').tap();
  await phone.locator('.toast').waitFor({ state: 'hidden' });
  await capture(phone, 'phone-save');
  await button(phone, '关闭').tap();
  const saved = await download(phone, '保存私人工作稿');
  const resume = await load();
  await resume
    .locator('input[type=file]')
    .setInputFiles({ name: 'private.paperalong', mimeType: 'application/octet-stream', buffer: saved });
  await resume.getByText('工作稿', { exact: true }).waitFor();
  assert.equal(await resume.getByLabel('给 AI 的要求').inputValue(), '等我核对统计口径');
  assert.ok(await resume.locator('.reading').evaluate((el) => el.scrollTop > 120));
  assert.match(await resume.locator('.excerpt p').textContent(), /树冠覆盖比例/);
  await resume.locator('.tab-row').getByText(/笔记/).click();
  await resume.locator('.note').getByText('确认相关性').waitFor();
  await button(resume, '记录').click();
  await button(resume, '已改段落 2').click();
  await resume.locator('.toast').waitFor({ state: 'hidden' });
  await capture(resume, 'changes');
  await resume.locator('.records .record-card').last().getByText('还原本段').click();
  assert.equal(await resume.locator('td').first().textContent(), '树冠覆盖率');
  assert.match(await resume.locator('article .line').nth(4).textContent(), /报告/);
  await button(resume, '撤销').click();
  assert.equal(await resume.locator('td').first().textContent(), '树冠覆盖比例');
  const again = await download(resume, '下载带修订标记的 Word 副本');
  const tracked = strFromU8(unzipSync(new Uint8Array(again))['word/document.xml']);
  assert.match(tracked, /w:delText/);
  assert.doesNotMatch(tracked, /等我核对|确认相关性/);
  assert.equal(requests.length, 0);
  await resume.close();
  console.log(
    '✓ mobile to desktop: private file, notes, input, scroll and selection, selective restore and tracked download',
  );
  const phoneData = await download(phone, '下载 Word 副本');
  const xml = strFromU8(unzipSync(new Uint8Array(phoneData))['word/document.xml']);
  assert.match(xml, /树冠覆盖比例/);
  assert.ok(!xml.includes('确认相关性'));
  const src = '\\section{研究结果}\r\n结果 $x^2$ 参见 \\cite{a}。\r\n';
  await phone
    .locator('input[type=file]')
    .setInputFiles({ name: 'review.tex', mimeType: 'text/plain', buffer: Buffer.from(src) });
  await phone.getByText('review.tex').waitFor();
  await phone.locator('.paper .katex').first().waitFor();
  await phone.locator('.prose').first().tap();
  await button(phone, '编辑').tap();
  await phone.getByLabel('修改文字').fill('结果 ⟦2⟧。');
  assert.ok(await button(phone, '应用修改').isDisabled());
  await phone.getByLabel('修改文字').fill('计算结果 ⟦1⟧ 参见 ⟦2⟧。');
  await button(phone, '应用修改').tap();
  await button(phone, '源码').tap();
  assert.match(await phone.locator('.source').textContent(), /计算结果/);
  assert.equal(
    (await download(phone, '下载 LaTeX 副本')).toString(),
    src.replace('结果 $', '计算结果 $'),
  );
  assert.equal(requests.length, 0);
  console.log('✓ mobile viewport: review, private notes, typography, outline, table, DOCX and TeX');
  await phone.close();
  app.stop();

  app = await runHost(true);
  const ai = await load();
  await ai.getByText('test-model').waitFor();
  await button(ai, '保留原文').click();
  const send = async (question) => {
    await ai.getByLabel('给 AI 的要求').fill(question);
    await button(ai, '发送').click();
    await ai.locator('.turn').last().getByText(question, { exact: true }).waitFor();
  };
  await ai.getByLabel('助手模式').selectOption('discuss');
  await button(ai, '附上前后文').click();
  await ai
    .locator('.context-preview')
    .getByText(/12 条城市街道/)
    .waitFor();
  await capture(ai, 'context');
  await send('讨论证据');
  assert.match(JSON.parse(requests[0].messages.at(-1).content).参考前文, /12 条城市街道/);
  assert.match(JSON.parse(requests[0].messages.at(-1).content).参考后文, /午后时段/);
  assert.equal(await ai.locator('.context-preview').count(), 0);
  assert.equal(await ai.locator('.suggestion').count(), 0);
  await ai.getByLabel('助手模式').selectOption('revise');
  await send('调整');
  assert.ok(!JSON.stringify(requests[1]).includes('12 条城市街道'));
  await ai.locator('article .line').nth(3).click();
  assert.equal(await ai.locator('.turn').count(), 0);
  await ai.getByLabel('给 AI 的要求').fill('这是另一段的草稿');
  await button(ai, '记录').click();
  await ai.locator('.record-card').filter({ hasText: '调整' }).getByText('继续讨论').click();
  assert.equal(await ai.locator('.turn').count(), 2);
  assert.ok(await ai.locator('.suggestion').isVisible());
  await send('再精简');
  assert.equal(requests.length, 3);
  const messages = requests[2].messages;
  assert.equal(messages.length, 6);
  assert.ok(!JSON.stringify(messages).includes('另一段的草稿'));
  assert.match(JSON.parse(messages.at(-1).content).当前候选, /呈正相关/);
  assert.ok(!JSON.stringify(messages).includes('2.1  街段选择'));
  assert.equal(await ai.locator('article .line').nth(4).textContent(), original);
  await button(ai, '应用修改').click();
  assert.equal(await ai.locator('article .line').nth(4).textContent(), '树荫与热舒适度相关。');
  assert.equal(await ai.locator('.turn').count(), 3);
  await ai.locator('article .line').nth(3).click();
  assert.equal(await ai.getByLabel('给 AI 的要求').inputValue(), '这是另一段的草稿');
  await button(ai, '记录').click();
  await capture(ai, 'conversations');
  await button(ai, 'AI 助手').click();
  await button(ai, '手写建议').click();
  await ai
    .getByLabel('修改文字')
    .fill(
      '本研究选取 21 条城市街道，结合微气候监测与行人问卷，探讨树冠覆盖率与夏季步行热舒适度之间的关系。',
    );
  await button(ai, '预览差异').click();
  await ai
    .locator('.number-check')
    .getByText(/请核对/)
    .waitFor();
  assert.match(await ai.locator('.number-check').textContent(), /12.*21/);
  await button(ai, '保留原文').click();
  assert.match(await ai.locator('article .line').nth(3).textContent(), /12 条城市街道/);
  assert.deepEqual(errors, []);
  console.log('✓ mock model: discuss, revise, refine, confirm, no unsolicited requests');
} finally {
  await browser?.close();
  app?.stop();
  fake.closeAllConnections();
  fake.close();
}
