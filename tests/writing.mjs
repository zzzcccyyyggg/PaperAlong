import assert from 'node:assert/strict';
import { selectLine } from './selection.mjs';
import { strFromU8, unzipSync } from 'fflate';

// Test layout viewport resizing (Android) and a keyboard which pans the
// visual viewport while the layout viewport stays full-height (iOS).
async function visibleArea(page, height, offsetTop = 0) {
  await page.evaluate(
    ([height, offsetTop]) => {
      for (const [name, value] of Object.entries({ height, offsetTop }))
        Object.defineProperty(visualViewport, name, { value, configurable: true });
      visualViewport.dispatchEvent(new Event('resize'));
      visualViewport.dispatchEvent(new Event('scroll'));
    },
    [height, offsetTop],
  );
  await page.waitForFunction(
    ([h, y]) => {
      const styles = document.documentElement.style;
      return (
        styles.getPropertyValue('--visual-height') === h + 'px' &&
        styles.getPropertyValue('--visual-top') === y + 'px'
      );
    },
    [height, offsetTop],
  );
}
async function within(locator) {
  const visible = await locator.evaluate((el) => {
    const r = el.getBoundingClientRect(),
      v = visualViewport;
    return (
      r.height > 0 &&
      r.top >= v.offsetTop - 1 &&
      r.bottom <= v.offsetTop + v.height + 1 &&
      r.left >= -1 &&
      r.right <= v.width + 1
    );
  });
  assert.ok(visible, String(locator) + ' must fit above the keyboard');
}

export async function checkWriting({ load, button, download, capture, requests }) {
  const p = await load(true);
  const count = requests.length;
  const tap = (name) => button(p, name).tap();
  const area = p.getByLabel('修改文字');
  const paper = p.locator('article .line').nth(4);
  const source = await paper.innerText();
  const text =
    '在树冠覆盖率较高的街道上，受访行人报告的热舒适度较高。结合街道尺度的观测数据，我们发现这一关联在午后更明显。由于样本量有限，这一发现仍需在其他城市和季节进一步验证。';
  await tap('编辑');
  await area.fill(text);
  await area.evaluate((el) => el.setSelectionRange(1, 6));
  await tap('插入“”');
  assert.equal(await area.inputValue(), text.slice(0, 1) + '“' + text.slice(1, 6) + '”' + text.slice(6));
  await tap('撤销输入');
  assert.equal(await area.inputValue(), text);
  await tap('重做输入');
  assert.ok((await area.inputValue()).includes('“'));
  await tap('撤销输入');
  await area.evaluate((el) =>
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })),
  );
  await area.press('Control+Enter');
  assert.ok(await area.isVisible());
  assert.equal(await paper.innerText(), source);
  await area.evaluate((el) =>
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })),
  );
  await capture(p, 'phone-writing');
  await tap('对照');
  await p.locator('.writer-proof ins').first().waitFor();
  await capture(p, 'phone-compare');
  await tap('继续写');
  await visibleArea(p, 345, 111);
  for (const control of [area, button(p, '交给 AI'), button(p, '应用并继续'), button(p, '应用修改')])
    await within(control);
  await area.fill('材料'.repeat(540));
  await area.evaluate((el) => el.setSelectionRange(400, 400));
  await p.keyboard.insertText('光标');
  assert.equal(await area.evaluate((el) => el.selectionStart), 402);
  await visibleArea(p, 263, 52);
  await within(area);
  await within(button(p, '应用修改'));
  await visibleArea(p, 844);
  await area.fill(text);
  await area.evaluate((el) => el.setSelectionRange(7, 10));
  await tap('下一处');
  const second = await area.inputValue();
  assert.notEqual(second, text);
  await area.fill('\n');
  assert.ok(await button(p, '应用修改').isDisabled());
  await area.fill('另一段，未写完。\n');
  assert.ok(await button(p, '应用修改').isEnabled());
  await tap('上一处');
  assert.equal(await area.inputValue(), text);
  assert.deepEqual(await area.evaluate((el) => [el.selectionStart, el.selectionEnd]), [7, 10]);
  await tap('收起');
  assert.equal(await paper.innerText(), source);
  const file = await download(p, '保存私人工作稿');
  const state = JSON.parse(strFromU8(unzipSync(new Uint8Array(file))['workspace.json']));
  assert.equal(state.drafts.length, 2);
  assert.equal(state.version, 3);
  const resume = await load();
  await resume
    .locator('#open-file')
    .setInputFiles({ name: '草稿.paperalong', mimeType: 'application/octet-stream', buffer: file });
  await button(resume, '续写').click();
  assert.equal(await resume.getByLabel('修改文字').inputValue(), text);
  assert.deepEqual(
    await resume.getByLabel('修改文字').evaluate((el) => [el.selectionStart, el.selectionEnd]),
    [7, 10],
  );
  await button(resume, '应用并继续').click();
  assert.equal(await resume.getByLabel('修改文字').inputValue(), '另一段，未写完。\n');
  await button(resume, '收起').click();
  assert.equal(await resume.locator('article .line').nth(4).innerText(), text);
  await button(resume, '撤销').click();
  assert.equal(await resume.locator('article .line').nth(4).innerText(), source);
  await button(resume, '专注写作').click();
  assert.equal(await resume.getByLabel('修改文字').inputValue(), source);
  await resume.keyboard.press('Escape');
  await resume.close();
  await tap('查看写作草稿');
  assert.equal(await p.locator('.writing-sample').count(), 2);
  await p.locator('.toast').waitFor({ state: 'hidden' });
  await capture(p, 'phone-drafts');
  await p.locator('.record-card').filter({ hasText: '样本量有限' }).getByText('继续写作').tap();
  await tap('交给 AI');
  assert.equal(requests.length, count);
  assert.ok(await p.locator('.writing-clip').isVisible());
  await tap('新建对话');
  assert.equal(await p.locator('.writing-clip').count(), 0);
  await p.getByLabel('选择对话').selectOption({ label: '论文修改' });
  assert.equal(await p.locator('.writing-clip').count(), 0);
  assert.equal(requests.length, count);
  await tap('返回写作');
  assert.equal(await area.inputValue(), text);
  await tap('交给 AI');
  await p.getByLabel('给 AI 的要求').fill('在我的草稿基础上精简结论，保留限定条件。');
  await capture(p, 'phone-handoff');
  await visibleArea(p, 322, 98);
  await within(p.getByLabel('给 AI 的要求'));
  await within(button(p, '发送'));
  await tap('发送');
  await visibleArea(p, 844);
  await p.locator('.turn').first().waitFor();
  assert.equal(requests.length, count + 1);
  const sent = JSON.parse(requests.at(-1).messages.at(-1).content);
  assert.equal(sent.当前候选, text);
  assert.equal(sent.选文, source);
  assert.doesNotMatch(JSON.stringify(sent), /另一段，未写完/);
  assert.equal(await p.locator('.writing-clip').count(), 0);
  assert.equal(await paper.innerText(), source);
  await tap('应用修改');
  await tap('查看写作草稿');
  const old = p.locator('.record-card').filter({ hasText: '样本量有限' });
  assert.match(await old.innerText(), /原句已变/);
  assert.equal(await old.getByText('继续写作').count(), 0);
  await button(p, '删除写作草稿').last().tap();
  assert.equal(await p.locator('.record-card').count(), 1);
  await tap('关闭侧栏');
  // Return to the real viewport before testing a browser which resizes
  // the entire layout, instead of keeping a simulated 844px height.
  await p.evaluate(() => {
    delete visualViewport.height;
    delete visualViewport.offsetTop;
    visualViewport.dispatchEvent(new Event('resize'));
  });
  await p.setViewportSize({ width: 320, height: 640 });
  await p.locator('#open-file').setInputFiles({
    name: 'guards.tex',
    mimeType: 'text/plain',
    buffer: Buffer.from('讨论 $x$ 的值，参见 \\cite{ref}。\n结果表明二者存在相关性。\n'),
  });
  await p.getByText('guards.tex').waitFor();
  await selectLine(p.locator('.prose').first());
  await tap('编辑');
  await area.fill('讨论 ⟦1⟧ 的值，参见 。');
  assert.equal(await button(p, '应用修改').isDisabled(), true);
  await area.evaluate((el) => el.setSelectionRange(el.value.length - 1, el.value.length - 1));
  await p.evaluate(() => document.fonts.ready);
  await capture(p, 'phone-guard');
  await tap('补回标记 ⟦2⟧');
  assert.equal(await area.inputValue(), '讨论 ⟦1⟧ 的值，参见 ⟦2⟧。');
  await p.setViewportSize({ width: 320, height: 342 });
  await p.waitForFunction(
    () => document.documentElement.style.getPropertyValue('--visual-height') === '342px',
  );
  await area.fill('分析 ⟦1⟧ 的值，参见 ⟦2⟧。');
  for (const control of [area, button(p, '交给 AI'), button(p, '应用并继续'), button(p, '应用修改')])
    await within(control);
  await tap('应用并继续');
  assert.equal(await area.inputValue(), '结果表明二者存在相关性。');
  assert.ok(await button(p, '撤销输入').isDisabled());
  await area.fill('二者呈正相关。');
  await tap('应用修改');
  await p.setViewportSize({ width: 320, height: 640 });
  await p.waitForFunction(
    () => document.documentElement.style.getPropertyValue('--visual-height') === '640px',
  );
  await tap('撤销');
  assert.equal(await p.locator('.prose').last().innerText(), '结果表明二者存在相关性。');
  const exported = (await download(p, '下载 LaTeX 副本')).toString();
  assert.equal(exported, '分析 $x$ 的值，参见 \\cite{ref}。\n结果表明二者存在相关性。\n');
  await p.close();
  console.log(
    '✓ writing: local undo, IME, viewport pan, draft and cursor handoff, one-shot AI and archived text',
  );
}
