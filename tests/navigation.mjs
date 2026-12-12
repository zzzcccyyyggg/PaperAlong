import assert from 'node:assert/strict';
import { selectLine } from './selection.mjs';

// Work with two proposals for the same selection, no API traffic. Resolving
// a resume entry must select the correct room as well as the target text.
export async function checkNavigation({ load, button, capture, requests }) {
  const page = await load();
  const click = (name) => button(page, name).click();
  const before = requests.length;
  const line = page.locator('.paper .line').nth(3);
  await selectLine(line);
  const original = await line.innerText();
  async function propose(value) {
    await click('手写建议');
    await page.getByLabel('修改文字').fill(value);
    await click('预览差异');
  }
  const first = '第一项建议仍需核对样本量。';
  const personal = '这是我自己的草稿。';
  await propose(first);
  await click('带入写作');
  await page.getByLabel('修改文字').fill(personal);
  await click('收起');
  await click('新建对话');
  await propose('第二种表述供小组讨论。');
  await click('继续写作');
  const list = page.locator('.resume-list');
  assert.equal(await list.locator('.resume-draft').count(), 1);
  assert.equal(await list.locator('.resume-proposal').count(), 2);
  await capture(page, 'resume-work');
  await list.locator('.resume-proposal').filter({ hasText: '第一项建议' }).click();
  assert.match(await page.locator('.suggestion').innerText(), /第一项/);
  assert.equal(await page.locator('.room-picker select option:checked').innerText(), '论文修改');
  page.removeAllListeners('dialog');
  let confirmation = '';
  page.once('dialog', async (d) => {
    confirmation = d.message();
    await d.dismiss();
  });
  await click('带入写作');
  assert.match(confirmation, /替换草稿/);
  assert.equal(await page.locator('.writer-dialog').count(), 0);
  await click('返回写作');
  assert.equal(await page.getByLabel('修改文字').inputValue(), personal);
  await click('收起');
  page.on('dialog', (d) => d.accept());
  await click('带入写作');
  assert.equal(await page.getByLabel('修改文字').inputValue(), first);
  await click('收起');
  assert.equal(await line.innerText(), original);
  await click('返回项目首页');
  await page.locator('.home-feature-actions button').filter({ hasText: '待确认' }).click();
  assert.equal(await list.locator('.resume-item').count(), 2);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Shift+f');
  await page.getByLabel('查找正文').fill('热舒适度');
  await page.locator('.paper-results button').first().click();
  assert.equal(await page.locator('.excerpt p').innerText(), '热舒适度');
  await click('清除正文搜索');
  assert.equal(requests.length, before);
  await page.close();
  console.log(
    '✓ navigation returns to exact conversation, preserves an existing draft and searches the manuscript',
  );
}
