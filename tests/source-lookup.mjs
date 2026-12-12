import assert from 'node:assert/strict';
import { selectLine } from './selection.mjs';

export async function checkSourceLookup({ load, button, requests, capture }) {
  const page = await load();
  const count = requests.length;
  const dialog = (name) => page.getByRole('dialog', { name, exact: true });
  const click = (name) => button(page, name).click();
  const phrase = '在树冠覆盖率较高的街道上';
  const line = page.locator('article .line').filter({ hasText: phrase });
  const select = () =>
    line.evaluate((el, phrase) => {
      const start = el.textContent.indexOf(phrase);
      const end = start + phrase.length;
      const parts = Array.from(el.querySelectorAll('[data-start]'));
      const a = parts.find((p) => Number(p.dataset.end) > start);
      const b = parts.find((p) => Number(p.dataset.end) >= end);
      window
        .getSelection()
        .setBaseAndExtent(
          a.firstChild,
          start - Number(a.dataset.start),
          b.firstChild,
          end - Number(b.dataset.start),
        );
    }, phrase);

  await click('参考文献');
  await page.getByLabel('选择文献文件').setInputFiles([
    {
      name: '街道微气候调查.md',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        '调查在七月进行。\n\n样本中，树冠覆盖率较高的街道在午后具有更高的步行热舒适度评分。这一关联受风速与相对湿度影响。\n\n附录记录了测量仪器与校准方法。',
      ),
    },
    {
      name: '城市文献.bib',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        '@article{summer, title={夏季步行环境调查}, author={李明}, year={2025}, abstract={问卷结果}}\n@article{other, title={无关记录}}',
      ),
    },
  ]);
  await page.getByLabel('城市文献.bib · summer').waitFor();
  for (const text of ['调查在七月进行', '夏季步行环境调查']) {
    await page.locator('.part').filter({ hasText: text }).getByText('引用', { exact: true }).click();
    if (text === '调查在七月进行') {
      await page.getByLabel('作者').fill('林华、周晨');
      await page.getByLabel('年份').fill('2024');
    }
    await click('保存条目');
    await button(dialog('引用管理'), '关闭').click();
  }
  await click('引用管理');
  await click('手动录入');
  await page.getByLabel('题名').fill('行人访谈记录');
  await click('保存条目');
  await button(dialog('引用管理'), '关闭').click();
  await click('完成');

  await select();
  await click('快速引用');
  const lookup = dialog('快速引用');
  assert.match(await lookup.innerText(), /街道上\[1\]/);
  await capture(page, 'quick-citation');
  await page.getByLabel('搜索引用条目').fill('林华');
  assert.doesNotMatch(await lookup.innerText(), /夏季步行环境调查/);
  await click('插入 [1]');
  await button(line, '查看引用 [1]').waitFor();
  assert.match(await line.textContent(), /街道上\[1\]，/);
  await button(line, '查看引用 [1]').press('Enter');
  const source = dialog('查看引用 [1]');
  assert.match(await source.innerText(), /第 2 段/);
  assert.match(await source.innerText(), /相对湿度/);
  await capture(page, 'source-lookup');
  await click('下一片段');
  assert.match(await source.innerText(), /测量仪器/);
  await page.getByLabel('查找文献片段').fill('七月');
  assert.equal(await source.locator('mark').innerText(), '七月');
  await click('返回正文');
  await select();
  await click('快速引用');
  assert.equal(await button(lookup, '插入 [1]').isDisabled(), true);
  await page.getByLabel('搜索引用条目').fill('李明');
  await click('插入 [2]');
  await button(line, '查看引用 [2]').click();
  const record = dialog('查看引用 [2]');
  assert.match(await record.innerText(), /问卷结果/);
  assert.doesNotMatch(await record.innerText(), /无关记录/);
  await click('返回正文');
  await click('撤销');
  assert.equal(await line.locator('.citation-marker').count(), 1);

  await page.setViewportSize({ width: 390, height: 844 });
  await button(line, '查看引用 [1]').click();
  await source.waitFor();
  await capture(page, 'phone-source');
  await click('返回正文');
  await page.setViewportSize({ width: 320, height: 660 });
  await selectLine(page.locator('article .line').filter({ hasText: '这一关联在午后' }));
  await click('快速引用');
  await lookup.waitFor();
  assert.ok(await lookup.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  await lookup.getByText('行人访谈记录').click();
  await click('插入 [3]');
  await click('查看引用 [3]');
  const manual = dialog('查看引用 [3]');
  assert.match(await manual.innerText(), /未附文献原文/);
  assert.equal(await manual.locator('.part-text').count(), 0);
  assert.equal(requests.length, count);
  await page.close();
  console.log('✓ numbered citation search, insertion, scoped source lookup and mobile reading');
}
