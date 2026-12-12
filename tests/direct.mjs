import assert from 'node:assert/strict';
import { strFromU8, unzipSync, strToU8, zipSync } from 'fflate';
import { readFile } from 'node:fs/promises';

async function selectText(node, start, end) {
  return node.evaluate(
    (line, [a, b]) => {
      const w = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      const r = new Range();
      let i = 0,
        t;
      while ((t = w.nextNode())) {
        if (i <= a && a < i + t.length) r.setStart(t, a - i);
        if (i < b && b <= i + t.length) r.setEnd(t, b - i);
        i += t.length;
      }
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(r);
      return s.toString();
    },
    [start, end],
  );
}

export async function checkDirect({ load, button, download, requests, capture }) {
  const p = await load();
  const count = requests.length;
  const hit = (name) => button(p, name).click();
  await p.getByText('test-model').waitFor();
  await hit('直写');
  const body = p.locator('article .line');
  const line = body.nth(3);
  const original = await line.textContent();
  await line.click();
  const field = p.getByRole('textbox', { name: '直写正文' });
  assert.ok(await field.isVisible());
  assert.deepEqual(await field.textContent(), original);
  await field.evaluate((el) =>
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })),
  );
  await field.press('Control+Enter');
  assert.ok(await field.isVisible());
  assert.ok(await button(p, '完成').isDisabled());
  await field.evaluate((el) =>
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })),
  );
  const revision = '本次调查在夏季开展。';
  await field.fill(revision);
  await field.press('Tab');
  assert.equal(await line.textContent(), revision);
  assert.equal(await field.textContent(), await body.nth(4).textContent());
  await field.fill('未完成的草稿。');
  await field.press('Escape');
  assert.equal(await field.count(), 0);
  assert.doesNotMatch(await body.nth(4).textContent(), /未完成/);
  await hit('撤销');
  assert.equal(await line.textContent(), original);
  await hit('重做');
  assert.equal(await line.textContent(), revision);
  await line.click();
  await field.fill('');
  assert.ok(await button(p, '完成').isDisabled());
  await body.nth(4).click();
  assert.equal(await field.textContent(), '');
  const next = '比较夏季树冠覆盖率与热舒适度。';
  await field.fill(next);
  await field.press('Control+End');
  await field.press('Enter');
  await p.getByLabel('新段落正文').fill('核对样本来源。');
  await hit('添加到正文');
  assert.equal(await body.nth(4).textContent(), '核对样本来源。');
  await hit('撤销');
  assert.equal(await line.textContent(), next);
  const doc = await download(p, '下载带修订标记的 Word 副本');
  const xml = strFromU8(unzipSync(new Uint8Array(doc))['word/document.xml']);
  assert.match(xml, /w:ins/);
  assert.match(xml, /w:delText/);
  await line.click();
  assert.equal(await selectText(field, 2, 4), '夏季');
  await hit('问选文');
  const ai = p.getByRole('dialog', { name: '选文助手' });
  assert.equal(await ai.locator('blockquote').textContent(), '夏季');
  await hit('关闭选文助手');
  await hit('正文');
  await hit('收起助手');
  const selected = await selectText(line, 2, 9);
  await button(p, '扩写').waitFor();
  await capture(p, 'selection');
  await hit('扩写');
  const input = p.getByLabel('选文要求');
  assert.match(await input.inputValue(), /扩写/);
  assert.equal(await ai.locator('blockquote').textContent(), selected);
  await hit('预览');
  assert.match(await p.locator('.assistant-preview').textContent(), /扩写/);
  await hit('返回编辑');
  assert.equal(requests.length, count);
  await hit('另开对话');
  await hit('提问');
  await input.fill('讨论证据');
  await hit('发送选文');
  await ai.getByText('这项研究只能说明相关性。').waitFor();
  assert.equal(JSON.parse(requests.at(-1).messages.at(-1).content).选文, selected);
  assert.equal(await line.textContent(), next);
  await p.getByLabel('选文对话').selectOption({ label: '论文修改' });
  assert.equal(await ai.getByText('这项研究只能说明相关性。').count(), 0);
  await hit('润色');
  await hit('发送选文');
  await button(ai, '采纳').waitFor();
  assert.equal(await line.textContent(), next);
  await capture(p, 'quick-ai');
  await hit('采纳');
  assert.equal(await line.textContent(), next.replace(selected, '这条街道的树荫与热舒适度呈正相关。'));
  await hit('撤销');
  assert.equal(await line.textContent(), next);
  assert.equal(requests.length, count + 2);
  const files = unzipSync(await readFile(new URL('../public/canopy.docx', import.meta.url)));
  files['word/document.xml'] = strToU8(
    strFromU8(files['word/document.xml']).replace(
      /<w:body>.*<w:sectPr/s,
      '<w:body><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>树木</w:t></w:r><w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>生长</w:t></w:r><w:r><w:t>指标</w:t></w:r></w:p><w:sectPr',
    ),
  );
  await p.locator('#open-file').setInputFiles({
    name: '研究.docx',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(zipSync(files)),
  });
  await p.getByText('研究.docx').waitFor();
  const sample = body.first();
  assert.equal(await sample.evaluate((l) => getComputedStyle(l).textAlign), 'center');
  assert.equal(
    await sample.getByText('生长', { exact: true }).evaluate((l) => getComputedStyle(l).fontStyle),
    'italic',
  );
  await selectText(sample, 1, 5);
  await p.locator('.excerpt p').getByText('木生长指', { exact: true }).waitFor({ state: 'attached' });
  await hit('直写');
  await sample.click();
  await selectText(field, 2, 4);
  await p.keyboard.insertText('高度');
  await hit('完成');
  assert.equal(await sample.textContent(), '树木高度指标');
  assert.equal(
    await sample.getByText('高度', { exact: true }).evaluate((l) => getComputedStyle(l).fontWeight),
    '700',
  );
  await p.close();

  const m = await load(true);
  const tap = (name) => button(m, name).tap();
  await m.setViewportSize({ width: 320, height: 640 });
  await tap('选文助手');
  const card = m.getByRole('dialog', { name: '选文助手' });
  const pos = await card.boundingBox();
  assert.ok(pos && Math.abs(pos.y + pos.height - 640) < 2, 'the phone card sits at the bottom');
  await m.getByLabel('选文要求').fill('保留数字');
  await m.setViewportSize({ width: 320, height: 310 });
  await m.waitForFunction(() => document.documentElement.hasAttribute('data-short-viewport'));
  const r = await button(m, '发送选文').boundingBox();
  assert.ok(r && r.y >= 0 && r.y + r.height <= 311);
  await m.setViewportSize({ width: 390, height: 844 });
  await tap('关闭选文助手');
  await tap('选文助手');
  assert.equal(await m.getByLabel('选文要求').inputValue(), '保留数字');
  await tap('关闭选文助手');
  await tap('直写');
  const para = m.locator('article .line').nth(3);
  await para.tap();
  await m.getByLabel('直写正文').fill(revision);
  await tap('完成');
  assert.equal(await para.textContent(), revision);
  assert.equal(requests.length, count + 2);
  await m.locator('#open-file').setInputFiles({
    name: '理论.tex',
    mimeType: 'text/plain',
    buffer: Buffer.from('观测条件 $x+y$。\n记录人群。'),
  });
  await m.getByText('理论.tex').waitFor();
  await tap('直写');
  await m.locator('article .line').first().tap();
  assert.equal(await m.getByLabel('修改文字').inputValue(), '观测条件 ⟦1⟧。');
  await tap('收起');
  await m.locator('article .line').nth(1).tap();
  await m.getByLabel('直写正文').fill('记录\\cmd。');
  assert.ok(await button(m, '完成').isDisabled());
  await tap('取消');
  assert.equal(await m.locator('article .line').nth(1).textContent(), '记录人群。');
  await m.close();
  console.log(
    '✓ in-place typing, native revisions, Word style ranges, inline AI, dialogue isolation, mobile confirmation',
  );
}
