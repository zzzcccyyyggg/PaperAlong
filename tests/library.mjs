import assert from 'node:assert/strict';

export async function checkLibrary({ load, button, capture, requests }) {
  const page = await load();
  const click = (name) => button(page, name).click();
  const question = '树冠蒸腾有什么证据？';
  const count = requests.length;
  await page.getByText('test-model').waitFor();
  await click('参考文献');
  await page.getByLabel('选择文献文件').setInputFiles({
    name: '实地调查.bib',
    mimeType: 'text/plain',
    buffer: Buffer.from(
      '@article{tree, title={树冠蒸腾调查}, author={李明}, year={2025}}\n@book{other, title={海底地形}}',
    ),
  });
  await page.getByLabel('实地调查.bib · tree').waitFor();
  await click('完成');
  await page.getByLabel('助手模式').selectOption('discuss');
  await page.getByLabel('给 AI 的要求').fill(question);
  await click('预览自动检索');
  const preview = page.getByRole('dialog', { name: '自动检索预览' });
  assert.match(await preview.innerText(), /树冠蒸腾调查/);
  assert.doesNotMatch(await preview.innerText(), /海底地形/);
  await capture(page, 'auto-search');
  await click('关闭');
  assert.equal(requests.length, count);
  await click('发送');
  await page.locator('.turn-ref').filter({ hasText: '实地调查.bib · tree' }).waitFor();
  const sent = JSON.parse(requests.at(-1).messages.at(-1).content);
  assert.equal(sent.文献摘录.length, 1);
  assert.match(sent.文献摘录[0].摘录, /树冠蒸腾调查/);
  await page.locator('.auto-source input').uncheck();
  await page.getByLabel('给 AI 的要求').fill('再次核对树冠蒸腾的证据。');
  await click('发送');
  await page.locator('.turn').nth(1).waitFor();
  assert.equal(JSON.parse(requests.at(-1).messages.at(-1).content).文献摘录, undefined);

  await page.locator('.auto-source input').check();
  await page.getByLabel('给 AI 的要求').fill('叶片水分散失如何测量？');
  await click('预览自动检索');
  assert.equal(requests.length, count + 2);
  await click('让 AI 检索');
  await preview.getByText('AI 检索词', { exact: true }).waitFor();
  assert.match(await preview.innerText(), /树冠蒸腾调查/);
  assert.doesNotMatch(await preview.innerText(), /海底地形/);
  assert.doesNotMatch(
    JSON.stringify(requests.at(-1).messages.slice(1)),
    /实地调查|海底地形|树冠蒸腾调查/,
  );
  await capture(page, 'research');
  await click('附到本轮');
  assert.equal(requests.length, count + 3);
  await click('发送');
  await page.locator('.turn').nth(2).waitFor();
  const expanded = JSON.parse(requests.at(-1).messages.at(-1).content);
  assert.equal(expanded.文献摘录[0].位置, 'tree');
  await click('参考文献');
  await page
    .locator('.part')
    .filter({ hasText: '树冠蒸腾调查' })
    .getByText('引用', { exact: true })
    .click();
  assert.equal(await page.getByLabel('题名').inputValue(), '树冠蒸腾调查');
  await page.getByLabel('作者').fill('李明、王晨');
  await capture(page, 'cite');
  await click('插入 [1]');
  await page.locator('article .line').filter({ hasText: '[1]。' }).first().waitFor();
  await click('参考文献');
  await click('引用管理');
  await click('手动录入');
  await page.getByLabel('题名').fill('补充实验记录');
  await click('保存条目');
  await page.locator('.citation-list').getByText('[2] 补充实验记录').waitFor();
  await capture(page, 'bibliography');
  await click('追加到文末');
  await page
    .locator('article .line')
    .filter({ hasText: '[1] 李明、王晨. 树冠蒸腾调查. 2025' })
    .waitFor();
  await page.locator('article .line').filter({ hasText: '[2] 补充实验记录' }).waitFor();
  assert.equal(requests.length, count + 4);
  await page.close();
  console.log(
    '✓ project source matching, retrieval opt-out, citation insertion and appended bibliography',
  );
}
