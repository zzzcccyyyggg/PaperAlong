// Two isolated cookie jars talking to an ephemeral server, no external accounts.
import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';

const dir = await mkdtemp(join(tmpdir(), 'paperalong-projects-'));
const invite = randomBytes(16).toString('hex'),
  password = randomBytes(16).toString('hex');
const app = spawn(process.execPath, ['server/start.mjs'], {
  env: {
    ...process.env,
    PORT: '0',
    PAPERALONG_DATA_DIR: dir,
    PAPERALONG_INVITE: invite,
    PAPERALONG_CHAT_URL: '',
    PAPERALONG_MODEL: '',
    PAPERALONG_API_KEY: '',
    PAPERALONG_QUOTA_MB: '32',
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const errors = [],
  requests = [];
let browser, origin;
const button = (p, name) => p.getByRole('button', { name, exact: true });
const click = (p, name) => button(p, name).click();
async function capture(p, name) {
  if (process.env.PAPERALONG_SCREENSHOTS)
    await p.screenshot({ path: join(process.env.PAPERALONG_SCREENSHOTS, name + '.png') });
}
async function load(phone = false) {
  const p = await browser.newPage({
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 920 },
    hasTouch: phone,
    isMobile: phone,
  });
  p.setDefaultTimeout(14000);
  p.on('pageerror', (e) => {
    console.error(e.message);
    errors.push(e.message);
  });
  p.on('request', (r) => {
    if (r.url().startsWith('http') && !r.url().startsWith(origin + '/')) errors.push('external network');
    if (r.method() === 'PUT') requests.push(r.headers());
  });
  p.on('dialog', (d) => d.accept());
  await p.goto(origin);
  await button(p, '我的项目').waitFor();
  return p;
}
async function sign(p, register) {
  await click(p, '我的项目');
  if (register) await click(p, '注册账号');
  await p.getByLabel('用户名').fill('同砚作者');
  await p.getByLabel('密码').fill(password);
  if (register) await p.getByLabel('邀请码').fill(invite);
  await click(p, register ? '创建账号' : '登录');
  await p.locator('.projects fieldset:enabled progress').waitFor();
}
async function saved(p) {
  await p.waitForFunction(() => document.querySelector('.cloud-trigger')?.title === '已同步');
}
async function project(p, name) {
  await p.locator('.project-open:enabled').filter({ hasText: name }).click();
  await p.locator('.projects').waitFor({ state: 'detached' });
  await saved(p);
}
async function fillAndWait(p, field, value, status = 200) {
  const result = p.waitForResponse((r) => r.request().method() === 'PUT');
  await p.getByLabel(field, { exact: true }).fill(value);
  const res = await result;
  assert.equal(res.status(), status, await res.text());
  if (status === 200) await saved(p);
}
try {
  const [log] = await once(app.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  origin = log.toString().match(/http:\/\/127\.0\.0\.1:\d+/u)[0];
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
  const desktop = await load();
  await sign(desktop, true);
  const name = '街道树荫与步行舒适度';
  await click(desktop.locator('dialog'), '新建论文');
  await desktop.getByLabel('论文标题').fill(name);
  await click(desktop, '开始写作');
  const draft = '记录街道树冠覆盖率。\n比较夏季两组步行路线。';
  await fillAndWait(desktop, '新段落正文', draft);
  await click(desktop, '收起');
  console.log('✓ created a cloud Word project and saved unfinished paragraphs');

  const phone = await load(true);
  await sign(phone, false);
  await project(phone, name);
  await click(phone, '续写新段落');
  assert.equal(await phone.getByLabel('新段落正文').inputValue(), draft);
  await capture(phone, 'phone-add');
  await click(phone, '添加到正文');
  await saved(phone);
  assert.equal(await phone.locator('.paper .line').count(), 3);
  await click(phone, '撤销');
  assert.equal(await phone.locator('.paper .line').count(), 1);
  await click(phone, '重做');
  const second = phone.locator('.paper .line').last();
  await second.click();
  await click(phone, '编辑');
  await fillAndWait(phone, '修改文字', '比较夏季两组步行路线的热舒适度。');
  await phone.reload();
  await click(phone, '续写');
  assert.match(await phone.getByLabel('修改文字').inputValue(), /热舒适度/);
  await click(phone, '应用修改');
  await saved(phone);
  await click(phone, '我的项目');
  await phone.locator('.projects fieldset:enabled progress').waitFor();
  await capture(phone, 'phone-projects');
  await click(phone, '历史版本');
  await click(phone, '保存版本');
  await phone.locator('.projects fieldset:enabled .version-row').first().waitFor();
  await capture(phone, 'phone-versions');
  await click(phone, '关闭');
  console.log('✓ phone resumed paragraphs, autosaved an active draft and created a checkpoint');

  await click(desktop, '续写新段落');
  await desktop.getByLabel('新段落正文').fill('桌面保留的不同版本。');
  await click(desktop, '添加到正文');
  await desktop.locator('.sync-warning').waitFor();
  await click(desktop, '我的项目');
  await click(desktop, '另存为新项目');
  await click(desktop, '确认保存');
  await desktop.locator('.projects').waitFor({ state: 'detached' });
  assert.match(await desktop.locator('article').innerText(), /桌面保留的不同版本/);
  await click(desktop, '我的项目');
  await desktop.locator('.project-open:enabled').first().waitFor();
  await capture(desktop, 'projects');
  await project(desktop, name);
  assert.match(await desktop.locator('article').innerText(), /热舒适度/);
  assert.doesNotMatch(await desktop.locator('article').innerText(), /桌面保留/);
  await click(desktop, '我的项目');
  await click(desktop, '历史版本');
  await click(desktop, '查看版本 1');
  await click(desktop, '恢复此版本');
  await desktop.locator('.projects').waitFor({ state: 'detached' });
  assert.equal(await desktop.locator('.paper .line').count(), 1);
  await click(desktop, '我的项目');
  await click(desktop, '重命名 ' + name);
  await desktop.getByLabel('项目名称').fill('已回滚项目');
  await click(desktop, '确认改名');
  await click(desktop, '删除 ' + name + ' 副本');
  await desktop.locator('.project-open:enabled').waitFor({ state: 'detached' });
  await click(desktop, '退出登录');
  await desktop.locator('.sections .active').waitFor({ state: 'attached' });
  console.log(
    '✓ concurrent edits preserved as copy, earlier cloud version restored, renamed and deleted',
  );

  await sign(desktop, false);
  await click(desktop, '关闭');
  // Import the built-in sample with a sizeable original, then exercise compact transfer.
  await click(desktop, '我的项目');
  await click(desktop, '保存到云端');
  await click(desktop, '确认保存');
  await desktop.locator('.projects').waitFor({ state: 'detached' });
  await desktop.locator('.paper .line').nth(4).click();
  await click(desktop, '编辑');
  await desktop.locator('.inline-edit').waitFor();
  await fillAndWait(desktop, '修改文字', '本段用于检查增量保存。');
  assert.ok(requests.some((h) => h['x-copy-source']));
  await desktop.reload();
  await click(desktop, '续写');
  assert.equal(await desktop.getByLabel('修改文字').inputValue(), '本段用于检查增量保存。');
  await click(desktop, '收起');
  for (const width of [320, 360, 390, 768, 860, 1095, 1201, 1280]) {
    await desktop.setViewportSize({ width, height: 810 });
    await desktop.waitForTimeout(150);
    for (const css of ['.toolbar', '.top']) {
      assert.ok(
        await desktop.locator(css).evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        css + ' overflow ' + width,
      );
    }
  }
  assert.deepEqual(errors, []);
  console.log('✓ compact autosave restored exact draft, toolbar fit 320–1280 px');
} catch (e) {
  for (const c of browser?.contexts() ?? [])
    for (const p of c.pages())
      console.error(
        'last page state',
        await p
          .locator('body')
          .innerText({ timeout: 2000 })
          .then((t) => t.slice(-430))
          .catch(() => 'closed'),
      );
  throw e;
} finally {
  await browser?.close();
  app.kill();
  if (app.exitCode === null && app.signalCode === null) await once(app, 'exit');
  await rm(dir, { recursive: true, force: true });
}
