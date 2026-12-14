import { checkPaste } from './paste.mjs';
import { checkFormatting } from './formatting.mjs';
import { checkAppearance } from './appearance.mjs';
import { checkDirect } from './direct.mjs';
import { checkSourceLookup } from './source-lookup.mjs';
import { checkMobileInput } from './mobile-input.mjs';
import { checkNavigation } from './navigation.mjs';
import { checkAssistantFlow } from './assistant-flow.mjs';
import { checkLibrary } from './library.mjs';
import { checkWriting } from './writing.mjs';
import assert from 'node:assert/strict';
import { selectLine } from './selection.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pdfFixture } from './pdf-fixture.mjs';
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
  const content = Array.isArray(prompt.历史问答)
    ? '蒸腾 transpiration'
    : prompt.作者要求 === '讨论证据'
      ? '这项研究只能说明相关性。'
      : prompt.作者要求 === '再精简'
        ? '树荫与热舒适度相关。'
        : prompt.作者要求 === '保留两段，调整衔接' && prompt.选文?.includes('\n')
          ? '街道树荫与步行体验。\n问卷结果'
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
      PAPERALONG_DATA_DIR: '',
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
  await desk.keyboard.press('ArrowLeft');
  assert.equal(await desk.getByLabel('修改文字').inputValue(), '本次研究选');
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
  await desk.locator('.record-card').getByText('还原').click();
  assert.match(await desk.locator('article .line').nth(3).textContent(), /^本研究选取 12/);
  await button(desk, '撤销').click();
  assert.equal(await desk.locator('.records .record-card').count(), 1);
  await button(desk, 'AI 助手').click();
  const selectedAcross = await desk.locator('article').evaluate((el) => {
    const lines = el.querySelectorAll('.line');
    window
      .getSelection()
      .setBaseAndExtent(
        lines[3].firstElementChild.firstChild,
        1,
        lines[4].firstElementChild.firstChild,
        3,
      );
    return window.getSelection().toString();
  });
  assert.match(selectedAcross, /^次研究选取[\s\S]+研究结$/u);
  await desk.context().grantPermissions(['clipboard-read'], { origin: app.origin });
  await desk.keyboard.press('Control+c');
  const copied = await desk.evaluate(() => navigator.clipboard.readText());
  assert.equal(copied, selectedAcross.replace(/\n+/gu, '\n'));
  assert.equal(await desk.evaluate(() => getSelection().toString()), selectedAcross);
  assert.equal(await desk.getByText('请在一个段落内划选文字').count(), 0);
  console.log(
    '✓ desktop: partial acceptance, undo, redo, native layout, tracked export, reopen and range edit',
  );
  await desk.close();

  const phone = await load(true);
  await capture(phone, 'phone');
  await button(phone, '和 AI 讨论').tap();
  await capture(phone, 'phone-review');
  await button(phone, '参考文献').tap();
  await phone.getByLabel('选择文献文件').setInputFiles([
    {
      name: '遮荫与步行.bib',
      mimeType: 'text/plain',
      buffer: Buffer.from('@article{shade2025, title={步行热舒适度调查}, year={2025}}'),
    },
    {
      name: '城市微气候.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('本次调查记录了街道遮荫与热舒适的关系。\n\n后续研究需要控制湿度与风速。'),
    },
  ]);
  await phone.getByLabel('遮荫与步行.bib · shade2025').check();
  await capture(phone, 'phone-library');
  assert.ok(await phone.getByRole('dialog').evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
  await button(phone, '附到本轮').tap();
  await button(phone, '新建对话').tap();
  assert.equal(await phone.locator('.clip-bar').count(), 0);
  await phone.getByLabel('选择对话').selectOption({ label: '论文修改' });
  await button(phone, '移除本轮摘录').tap();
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
  // Word zoom changes page geometry without altering the author's font size.
  const wordPage = phone.locator('.word-sheet').first();
  const fontSize = () =>
    phone
      .locator('.manuscript .prose')
      .first()
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const wordSize = await fontSize();
  const pageWidth = (await wordPage.boundingBox()).width;
  await button(phone, '阅读设置').tap();
  await phone.getByTitle('调大').tap();
  await button(phone, '关闭').tap();
  await phone.waitForFunction(
    (width) => document.querySelector('.word-sheet').getBoundingClientRect().width > width,
    pageWidth,
  );
  assert.equal(await fontSize(), wordSize);
  await button(phone, '展开目录').tap();
  await phone
    .locator('.sections')
    .getByText(/结果与分析/)
    .tap();
  await selectLine(phone.locator('td .line').first());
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
  await button(resume, '参考文献').click();
  await resume
    .locator('.part-text')
    .getByText(/步行热舒适度调查/)
    .waitFor();
  assert.equal(await resume.locator('.part input:checked').count(), 0);
  await button(resume, '完成').click();
  await resume.locator('.tab-row').getByText(/笔记/).click();
  await resume.locator('.note').getByText('确认相关性').waitFor();
  await button(resume, '记录').click();
  await button(resume, '修改记录 2').click();
  await resume.locator('.toast').waitFor({ state: 'hidden' });
  await capture(resume, 'changes');
  await resume.locator('.records .record-card').last().getByText('还原').click();
  assert.equal(await resume.locator('td').first().textContent(), '树冠覆盖率');
  assert.match(await resume.locator('article .line').nth(4).textContent(), /报告/);
  await button(resume, '撤销').click();
  assert.equal(await resume.locator('td').first().textContent(), '树冠覆盖比例');
  const again = await download(resume, '下载带修订标记的 Word 副本');
  const tracked = strFromU8(unzipSync(new Uint8Array(again))['word/document.xml']);
  assert.match(tracked, /w:delText/);
  assert.doesNotMatch(tracked, /等我核对|确认相关性|shade2025|后续研究需要控制/);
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
  const texSize = await fontSize();
  await button(phone, '阅读设置').tap();
  await phone.getByTitle('调大').tap();
  await button(phone, '关闭').tap();
  assert.ok((await fontSize()) > texSize);
  await selectLine(phone.locator('.prose').first());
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
  await selectLine(ai.locator('article .line').nth(3));
  assert.equal(await ai.locator('.turn').count(), 2);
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
  await selectLine(ai.locator('article .line').nth(3));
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
  await send('沿用前面的结论，调整这一段');
  assert.equal(requests[3].messages.length, 8);
  assert.equal(JSON.parse(requests[3].messages.at(-1).content).当前候选, '');
  assert.match(JSON.parse(requests[3].messages.at(-1).content).选文, /12 条/);
  const selection = await ai.locator('.excerpt p').textContent();
  await button(ai, '新建对话').click();
  assert.equal(await ai.locator('.turn').count(), 0);
  assert.equal(await ai.locator('.suggestion').count(), 0);
  assert.equal(await ai.locator('.excerpt p').textContent(), selection);
  await button(ai, '管理对话').click();
  await ai.getByLabel('对话名称').fill('核对文献');
  await button(ai, '保存名称').click();
  await button(ai, '清除选文').click();
  assert.equal(await ai.getByLabel('助手模式').inputValue(), 'discuss');
  await button(ai, '参考文献').click();
  await ai.getByLabel('选择文献文件').setInputFiles([
    { name: '街道热舒适.pdf', mimeType: 'application/pdf', buffer: pdfFixture() },
    {
      name: '调查笔记.md',
      mimeType: 'text/plain',
      buffer: Buffer.from('分时段记录树荫覆盖率，同时记录气温、湿度和行人对舒适度的评价。'),
    },
  ]);
  await ai.getByText('调查笔记.md', { exact: true }).first().waitFor();
  assert.equal(
    await ai
      .locator('.library-status.error')
      .textContent({ timeout: 400 })
      .catch(() => ''),
    '',
  );
  await ai.getByLabel('搜索文献').fill('shade');
  await ai.getByLabel('街道热舒适.pdf · 第 1 页').check();
  assert.equal((await ai.locator('.part-text mark').textContent()).toLowerCase(), 'shade');
  await capture(ai, 'search');
  await ai.getByLabel('搜索文献').fill('');
  await capture(ai, 'library');
  await button(ai, '附到本轮').click();
  assert.equal(requests.length, 4);
  await send('这篇文献能够支持因果判断吗？');
  const sourceRequest = requests[4].messages;
  assert.equal(sourceRequest.length, 2);
  const plain = JSON.parse(sourceRequest.at(-1).content);
  assert.equal(plain.选文, '');
  assert.equal(plain.文献摘录[0].位置, '第 1 页');
  assert.match(plain.文献摘录[0].摘录, /correlated/);
  assert.doesNotMatch(JSON.stringify(sourceRequest), /Wind speed|分时段记录|12 条|沿用/);
  assert.equal(await ai.locator('.clip-bar').count(), 0);
  await selectLine(ai.locator('article .line').nth(3));
  assert.equal(await ai.locator('.turn').count(), 1);
  await capture(ai, 'conversation');
  await send('结合刚才的讨论修改');
  assert.equal(requests[5].messages.length, 4);
  assert.doesNotMatch(JSON.stringify(requests[5].messages.slice(1)), /correlated|文献摘录|沿用/);
  await button(ai, '记录').click();
  await button(ai, '对话 2').click();
  await capture(ai, 'rooms');
  await ai.locator('.room-heading').filter({ hasText: '论文修改' }).click();
  assert.equal(await ai.locator('.excerpt p').textContent(), selection);
  await ai.getByLabel('选择对话').selectOption({ label: '论文修改' });
  assert.equal(await ai.locator('.turn').count(), 4);
  await ai.locator('.turn-quote').first().click();
  await ai.getByText('树荫与热舒适度相关。', { exact: true }).last().waitFor();
  assert.equal(await ai.locator('.excerpt p').textContent(), '树荫与热舒适度相关。');
  await ai.getByLabel('选择对话').selectOption({ label: '核对文献' });
  await button(ai, '管理对话').click();
  await button(ai, '删除对话').click();
  assert.equal(await ai.locator('.turn').count(), 4);
  console.log('✓ independent rooms, cross-passage turns, searchable local PDF and one-time excerpts');
  await ai.close();
  await checkWriting({ load, button, download, capture, requests });
  await checkLibrary({ load, button, capture, requests });
  await checkAssistantFlow({ load, button, requests, capture });
  await checkNavigation({ load, button, requests, capture });
  await checkAppearance({ load, button, capture });
  await checkPaste({ load, button, download, requests });
  await checkFormatting({ load, button, download, capture, requests });
  await checkDirect({ load, button, download, requests, capture });
  await checkSourceLookup({ load, button, requests, capture });
  await checkMobileInput({ load, button, capture });
  assert.deepEqual(errors, []);
  console.log('✓ mock model: discuss, revise, refine, confirm, no unsolicited requests');
} finally {
  await browser?.close();
  app?.stop();
  fake.closeAllConnections();
  fake.close();
}
