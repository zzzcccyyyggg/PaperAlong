import assert from 'node:assert/strict';
import { selectLine } from './selection.mjs';

export async function checkMobileInput({ load, button, capture }) {
  const phone = await load(true);
  const tap = (name) => button(phone, name).tap();
  const field = phone.getByLabel('草稿内容');
  const caret = () => field.evaluate((el) => el.selectionStart);
  await tap('打草稿');
  const sample = '街道样本。';
  await field.fill(sample);
  await field.evaluate((el) => el.setSelectionRange(0, 2));
  await tap('插入“”');
  assert.equal(await field.inputValue(), '“街道”样本。');
  await tap('撤销输入');
  assert.equal(await field.inputValue(), sample);
  await tap('重做输入');
  assert.equal(await field.inputValue(), '“街道”样本。');

  const symbols = 'e\u0301👩‍🔬';
  await field.fill(symbols);
  await tap('光标左移');
  assert.equal(await caret(), 2);
  await tap('光标左移');
  assert.equal(await caret(), 0);
  await tap('光标右移');
  assert.equal(await caret(), 2);
  await field.evaluate((el) =>
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })),
  );
  await field.press('Control+Enter');
  assert.ok(await button(phone, '添加到正文').isDisabled());
  await field.evaluate((el) =>
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })),
  );

  const long = '沿街树荫为行人提供了遮蔽。\n'.repeat(80) + '进一步比较树冠覆盖率与热舒适度。';
  await field.fill(long);
  await tap('收起');
  await tap('继续草稿');
  assert.equal(await field.inputValue(), long);
  assert.equal(await caret(), long.length);
  await phone.setViewportSize({ width: 320, height: 345 });
  await phone.waitForFunction(
    () => document.documentElement.style.getPropertyValue('--visual-height') === '345px',
  );
  await phone.waitForFunction(() => {
    const el = document.querySelector('.writer-field textarea');
    return el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 3;
  });
  for (const item of [
    field,
    button(phone, '光标左移'),
    button(phone, '添加并继续'),
    button(phone, '添加到正文'),
  ]) {
    const rect = await item.boundingBox();
    assert.ok(rect && rect.height > 0 && rect.y >= 0 && rect.y + rect.height <= 345);
  }
  await capture(phone, 'phone-add-keyboard');
  await field.fill('比较街道树荫。\n补充时段分组。');
  const current = await field.elementHandle();
  await tap('添加并继续');
  assert.ok(await current.evaluate((el) => el === document.activeElement));
  assert.ok(await button(phone, '撤销输入').isDisabled());
  await field.press('Control+z');
  assert.equal(await field.inputValue(), '');
  await phone.keyboard.insertText('考虑天气条件。');
  await tap('添加到正文');
  assert.match(
    await phone.locator('.paper').innerText(),
    /比较街道树荫。\s+补充时段分组。\s+考虑天气条件。/u,
  );
  await phone.setViewportSize({ width: 390, height: 710 });
  await phone.locator('#open-file').setInputFiles({
    name: 'caret.tex',
    mimeType: 'text/plain',
    buffer: Buffer.from('比值 $a/b$。\n'),
  });
  await phone.getByText('caret.tex').waitFor();
  await selectLine(phone.locator('.prose').first());
  await tap('编辑');
  const edit = phone.getByLabel('修改文字');
  const at = (await edit.inputValue()).indexOf('⟦1⟧');
  assert.ok(at > 0);
  await edit.evaluate((el, start) => el.setSelectionRange(start, start), at);
  await tap('光标右移');
  assert.equal(await edit.evaluate((el) => el.selectionStart), at + 3);
  await tap('光标左移');
  assert.equal(await edit.evaluate((el) => el.selectionStart), at);
  await phone.close();
  console.log('✓ mobile input: caret, IME, short viewport, paragraph focus and independent undo');
}
