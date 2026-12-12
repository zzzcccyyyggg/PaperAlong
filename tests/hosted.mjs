// One actual PaperAlong server, an isolated identity and model service, two
// devices and a second login sharing the first device's cookie jar.
import assert from 'node:assert/strict';
import { selectLine } from './selection.mjs';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { startHost } from './host-fixture.mjs';

const host = await startHost();
const dir = await mkdtemp(join(tmpdir(), 'paperalong-platform-'));
const probe = createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const port = probe.address().port;
const origin = 'http://127.0.0.1:' + port;
probe.close();
await once(probe, 'close');
const app = spawn(process.execPath, ['server/start.mjs'], {
  env: {
    ...host.env,
    HOST: '127.0.0.1',
    PORT: String(port),
    PAPERALONG_PUBLIC_ORIGIN: origin,
    PAPERALONG_DATA_DIR: dir,
    PAPERALONG_SITE_NAME: '青禾写作',
    PAPERALONG_THEME: 'ocean',
    PAPERALONG_HOME_URL: 'https://campus.example.org/',
    PAPERALONG_WALLET_URL: 'https://campus.example.org/usage',
    PAPERALONG_INVITE: '',
    PAPERALONG_CHAT_URL: '',
    PAPERALONG_API_KEY: '',
    PAPERALONG_MODEL: '',
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const errors = [];
const calls = () => host.calls.filter((c) => c.path === '/v1/complete');
const click = (p, name) => p.getByRole('button', { name, exact: true }).click();
const saved = (p) =>
  p.waitForFunction(() => document.querySelector('.cloud-trigger')?.title === '已同步');
async function capture(p, name) {
  if (process.env.PAPERALONG_SCREENSHOTS)
    await p.screenshot({ path: join(process.env.PAPERALONG_SCREENSHOTS, name + '.png') });
}
let browser, desk, phone;
async function login(mobile) {
  const ctx = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 920 },
    hasTouch: mobile,
    isMobile: mobile,
  });
  ctx.setDefaultTimeout(15000);
  ctx.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)));
  ctx.on('request', (req) => {
    if (
      req.url().startsWith('http') &&
      !req.url().startsWith(origin + '/') &&
      !req.url().startsWith(host.env.PAPERALONG_AUTHORIZE_URL + '?')
    )
      errors.push('unexpected request');
    if (req.url().includes(host.env.PAPERALONG_BRIDGE_SECRET))
      errors.push('private configuration exposed');
  });
  const p = await ctx.newPage();
  await p.goto(origin);
  const sign = p.getByRole('link', { name: '登录', exact: true });
  await sign.waitFor();
  if (!mobile) {
    const chooser = p.waitForEvent('filechooser');
    await click(p, '导入论文');
    await (
      await chooser
    ).setFiles({
      name: '步行观察.tex',
      mimeType: 'text/plain',
      buffer: Buffer.from('街道两侧均设有步道。'),
    });
    const line = p.locator('article .line').first();
    await line.waitFor();
    await p.locator('.busy').waitFor({ state: 'detached' });
    await line.click();
    assert.match(await line.innerText(), /街道两侧/);
    await p.goto(origin);
    await sign.waitFor();
  }
  assert.match(await p.title(), /青禾写作/);
  assert.equal(await p.locator('html').getAttribute('data-site-theme'), 'ocean');
  assert.equal(
    await p.getByRole('link', { name: '我的钱包' }).getAttribute('href'),
    'https://campus.example.org/usage',
  );
  assert.equal(await p.getByText('注册账号').count(), 0);
  const demo = p.getByRole('region', { name: '模拟改稿演示' });
  await demo.waitFor();
  const callsBefore = calls().length;
  const original = await demo.locator('mark').innerText();
  const suggestion = await demo.locator('.revision-note p').innerText();
  await click(demo, '采纳建议');
  assert.equal(await demo.locator('mark').innerText(), suggestion);
  await click(demo, '撤销修改');
  assert.equal(await demo.locator('mark').innerText(), original);
  await click(demo, '换个示例');
  assert.notEqual(await demo.locator('mark').innerText(), original);
  assert.equal(calls().length, callsBefore);
  assert.ok(
    await demo.evaluate((box) => {
      const text = box.querySelector('.revision-page p').getBoundingClientRect();
      const note = box.querySelector('.revision-note').getBoundingClientRect();
      const home = box.closest('.project-home');
      return note.top > text.bottom && home.scrollWidth <= home.clientWidth;
    }),
  );
  await p.getByText('AI 会看到哪些内容？', { exact: true }).click();
  await p.locator('.welcome-help details[open] p').waitFor();
  await sign.click();
  await p.locator('.project-home fieldset:enabled .home-account').waitFor();
  // The desktop account starts empty. The phone then sees its first saved project.
  if (mobile) {
    assert.equal(await p.locator('.welcome').count(), 0);
  } else {
    await demo.waitFor();
    await click(p, '刷新项目列表');
    await p.locator('.project-home fieldset:enabled .home-account').waitFor();
  }
  assert.match(await p.locator('.home-account').innerText(), /林同学/);
  assert.doesNotMatch(await p.locator('body').innerText(), /external:/);
  assert.equal(await p.evaluate(() => document.cookie), '');
  return p;
}

try {
  await once(app.stdout, 'data', { signal: AbortSignal.timeout(12000) });
  const health = await fetch(origin + '/api/health').then((r) => r.json());
  assert.equal(health.mode, 'hosted');
  assert.equal(health.ok, true);
  assert.equal((await fetch(origin + '/api/status').then((r) => r.json())).model, null);
  assert.equal(
    (
      await fetch(origin + '/api/account', {
        headers: {
          Origin: 'https://other.example.org',
          'X-Forwarded-Host': 'other.example.org',
          'X-Forwarded-Proto': 'https',
        },
      })
    ).status,
    403,
  );
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
  desk = await login(false);
  const title = '城市绿荫与夏季步行舒适度';
  await click(desk, '新建论文');
  await desk.getByLabel('论文标题').fill(title);
  await click(desk, '开始写作');
  const text = '在同一街道分别记录有树荫和无遮挡路段的步行体验。';
  await desk.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '论文正文');
  const initial = desk.waitForResponse((r) => r.request().method() === 'PUT');
  await desk.keyboard.insertText(text);
  assert.equal((await initial).status(), 200);
  await saved(desk);
  assert.deepEqual(await desk.locator('.paper .line').allTextContents(), [title, text]);
  phone = await login(true);
  await phone.locator('.project-open').getByText(title, { exact: true }).waitFor();
  await capture(phone, 'hosted-phone');
  assert.equal(calls().length, 0);
  console.log('✓ platform login, branding and desktop-to-phone project sync without a model call');

  await selectLine(desk.locator('.paper .line').last());
  await desk.getByText('fixture-model', { exact: true }).waitFor();
  await desk.getByLabel('助手模式').selectOption('discuss');
  const input = desk.getByLabel('给 AI 的要求');
  const paper = await desk.locator('.manuscript').innerText();
  host.status['/v1/complete'] = 402;
  await input.fill('这组观察还需要控制哪些变量？');
  await click(desk, '发送');
  await desk.getByText(/余额不足/).waitFor();
  assert.equal(await desk.locator('.manuscript').innerText(), paper);
  assert.equal(calls().length, 1);
  assert.equal(calls()[0].body.subject, host.users.alice.subject);
  delete host.status['/v1/complete'];
  host.answer = '建议记录测量时段、气温和风速，比较相近条件下的步行体验。';
  await click(desk, '发送');
  await desk.locator('.turn').getByText(host.answer, { exact: true }).waitFor();
  assert.equal(calls().length, 2);
  assert.notEqual(calls()[0].body.requestId, calls()[1].body.requestId);
  await saved(desk);
  await capture(desk, 'hosted-desktop');
  console.log(
    '✓ balance error kept the manuscript and question, explicit retry billed the same account',
  );

  // An upgrade must never reload a manuscript in use.
  await desk.route('**/api/account', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), version: '42.0.0' } });
  });
  await desk.evaluate(() => window.dispatchEvent(new Event('focus')));
  await desk.getByText(/工作台已更新/).waitFor();
  assert.equal(await desk.locator('.manuscript').innerText(), paper);
  await click(desk, '稍后刷新');
  await desk.unroute('**/api/account');
  // Simulate revocation during a save. The failed draft must still be editable
  // after the original owner authenticates, even if another account signs in first.
  await click(desk, '编辑');
  const draft = '正在补充尚未同步的现场记录。';
  const rejected = desk.waitForResponse((r) => r.request().method() === 'PUT' && r.status() === 401);
  await desk.getByLabel('修改文字').fill(draft);
  host.revoke('alice');
  await rejected;
  const lock = desk.getByRole('dialog', { name: '工作台已锁定' });
  await lock.waitFor();
  await desk.keyboard.press('Escape');
  assert.ok(await lock.isVisible());
  assert.equal(await desk.locator('article').isVisible(), false);
  host.user = 'bob';
  const other = await desk.context().newPage();
  await other.goto(origin + '/api/auth/start');
  await other.locator('fieldset:enabled .home-account').waitFor();
  assert.match(await other.locator('.home-account').innerText(), /陈同学/);
  assert.equal(await other.locator('.project-open').count(), 0);
  await click(desk, '重新检查');
  await lock.getByText(/切换账号/).waitFor();
  await capture(desk, 'hosted-lock');
  assert.equal(await desk.getByLabel('修改文字').isVisible(), false);
  assert.equal(calls().length, 2);
  host.user = 'alice';
  const resumed = desk.waitForResponse((r) => r.request().method() === 'PUT' && r.status() === 200);
  await other.goto(origin + '/api/auth/start');
  await other.locator('fieldset:enabled .home-account').waitFor();
  await desk.bringToFront();
  await lock.waitFor({ state: 'detached' });
  await resumed;
  await saved(desk);
  assert.equal(await desk.getByLabel('修改文字').inputValue(), draft);
  await phone.reload();
  await phone.getByRole('link', { name: '登录', exact: true }).click();
  await phone.locator('.home-feature-actions button').filter({ hasText: '续写草稿' }).click();
  assert.equal(await phone.getByLabel('修改文字').inputValue(), draft);
  assert.equal(calls().length, 2);
  console.log(
    '✓ revoked account locked the old tab, a different user could not unlock it, original draft synced again',
  );

  host.user = 'bob';
  await other.goto(origin + '/api/auth/start');
  await other.locator('fieldset:enabled .home-account').waitFor();
  await lock.waitFor();
  assert.equal(await other.locator('.project-open').count(), 0);
  await click(other, '退出登录');
  await other.getByRole('link', { name: '登录', exact: true }).waitFor();
  assert.ok(host.calls.some((c) => c.path === '/v1/logout'));
  console.log('✓ direct same-browser account switch and remote logout');

  // Bob has an empty library. Re-selecting the same file after cancel must work.
  await other.getByRole('link', { name: '登录', exact: true }).click();
  await other.locator('fieldset:enabled .home-account').waitFor();
  let uploads = 0;
  other.on('request', (r) => {
    if (r.method() === 'POST' && r.url() === origin + '/api/projects') uploads++;
  });
  const dialog = other.getByRole('dialog', { name: '导入论文', exact: true });
  async function selectPaper() {
    const chooser = other.waitForEvent('filechooser');
    await click(other, '导入论文');
    await (await chooser).setFiles('public/canopy.docx');
    await dialog.waitFor();
  }
  await selectPaper();
  const projectName = dialog.getByLabel('项目名称');
  assert.equal(await projectName.inputValue(), 'canopy');
  await dialog.getByRole('button', { name: '仅在本机打开' }).waitFor();
  await click(dialog, '关闭');
  await dialog.waitFor({ state: 'detached' });
  assert.equal(uploads, 0);
  await selectPaper();
  const imported = '导入的绿荫论文';
  await projectName.fill(imported);
  await click(dialog, '保存到云端');
  await saved(other);
  await other.locator('.paper .line').nth(4).waitFor();
  assert.equal(uploads, 1);
  await click(other, '我的项目');
  await other.locator('.project-open').getByText(imported, { exact: true }).waitFor();
  assert.equal(calls().length, 2);
  assert.deepEqual(errors, []);
  console.log('✓ cancelled Word import stayed local, confirmed import synced without a model call');
} catch (e) {
  for (const p of [desk, phone])
    if (p) {
      await capture(p, p === desk ? 'failed-desk' : 'failed-phone').catch(() => {});
      console.error(
        (
          await p
            .locator('body')
            .innerText()
            .catch(() => '')
        ).slice(-550),
      );
    }
  throw e;
} finally {
  await browser?.close();
  app.kill();
  await host.close();
  await rm(dir, { recursive: true, force: true });
}
