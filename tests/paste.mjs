import assert from 'node:assert/strict';
import { selectLine } from './selection.mjs';

// Keep precise clipboard formats, including breaks that the OS might normalize.
async function paste(body, formats) {
  await body.evaluate((el, data) => {
    const clipboardData = new DataTransfer();
    for (const [type, text] of Object.entries(data)) clipboardData.setData(type, text);
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  }, formats);
}

export async function checkPaste({ load, button, download, requests }) {
  const count = requests.length;
  const p = await load();
  const body = p.getByRole('textbox', { name: '论文正文' });
  const lines = p.locator('.manuscript .line');
  const original = await lines.allTextContents();
  const line = lines.nth(3);
  await selectLine(line);
  await p.keyboard.press('Control+b');
  await line.evaluate((el) => getSelection().collapse(el.firstElementChild.firstChild, 2));
  await paste(body, {
    'text/plain': '甲\t乙\r\n丙\v丁\f戊\u2028己\u2029\n庚',
    'text/html': '<p>仅在没有纯文本时使用</p>',
  });
  const expected = [
    ...original.slice(0, 3),
    original[3].slice(0, 2) + '甲  乙',
    '丙',
    '丁',
    '戊',
    '己',
    '',
    '庚' + original[3].slice(2),
    ...original.slice(4),
  ];
  const weight = () =>
    lines
      .nth(4)
      .locator('[data-start="0"]')
      .evaluate((el) => getComputedStyle(el).fontWeight);
  assert.deepEqual(await lines.allTextContents(), expected);
  assert.equal(await weight(), '700');
  await p.keyboard.press('Control+z');
  assert.deepEqual(await lines.allTextContents(), original);
  await p.keyboard.press('Control+Shift+z');
  assert.deepEqual(await lines.allTextContents(), expected);
  const docx = await download(p, '下载 Word 副本');
  await p.locator('#open-file').setInputFiles({
    name: '粘贴复核.docx',
    mimeType: 'application/octet-stream',
    buffer: docx,
  });
  await p.getByText('粘贴复核.docx', { exact: true }).waitFor();
  assert.deepEqual(await lines.allTextContents(), expected);
  assert.equal(await weight(), '700');

  // A title-only paper starts with the caret in its first empty line.
  const title = '粘贴试验';
  await button(p, '新建论文').click();
  await p.getByLabel('论文标题').fill(title);
  await button(p, '开始写作').click();
  await p.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '论文正文');
  assert.deepEqual(await lines.allTextContents(), [title, '']);
  const probes = [];
  await p.route('https://paperalong-paste.invalid/**', (route) => {
    probes.push(route.request().url());
    return route.abort();
  });
  await paste(body, {
    'text/html':
      '<script>window.pasteExecuted = true</script><p>第一行</p><p><b>第二行</b></p>' +
      '<img src="https://paperalong-paste.invalid/probe.png">',
  });
  assert.deepEqual(await lines.allTextContents(), [title, '第一行', '第二行']);
  assert.equal(await body.locator('script, img, b').count(), 0);
  assert.equal(await p.evaluate(() => window.pasteExecuted), undefined);

  // An object without text should not replace (delete) selected prose.
  await selectLine(lines.nth(1));
  await paste(body, {
    'text/plain': '\ufffc',
    'text/html': '<img src="https://paperalong-paste.invalid/p.png">',
  });
  assert.deepEqual(await lines.allTextContents(), [title, '第一行', '第二行']);
  await p.getByText('剪贴板中没有可粘贴的文字。', { exact: true }).waitFor();
  await lines.last().evaluate((el) => getSelection().collapse(el, el.childNodes.length));

  // Some engines report the BR itself as the caret container and provide
  // only InputEvent.data for a paste, without a readable clipboard item.
  await p.keyboard.press('Enter');
  await lines
    .last()
    .locator('br')
    .evaluate((br) => {
      getSelection().collapse(br, 0);
      br.closest('.manuscript').dispatchEvent(
        new InputEvent('beforeinput', {
          inputType: 'insertFromPaste',
          data: '第三行\t说明\u2028第四行',
          dataTransfer: new DataTransfer(),
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  assert.deepEqual(await lines.allTextContents(), [title, '第一行', '第二行', '第三行  说明', '第四行']);

  // Exercise native paste in the separate selection editor. Synthetic paste
  // events alone cannot trigger the browser's default textarea insertion.
  await selectLine(lines.nth(1));
  await p.keyboard.press('F2');
  const field = p.getByLabel('修改文字');
  await field.selectText();
  await p
    .context()
    .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(p.url()).origin });
  await p.evaluate(() => navigator.clipboard.writeText('样本\t说明\n后续\u2028比较'));
  await p.keyboard.press('Control+v');
  assert.equal(await field.inputValue(), '样本  说明\n后续\n比较');
  await field.press('Control+z');
  assert.equal(await field.inputValue(), '第一行');
  await field.press('Control+Shift+z');
  assert.equal(await field.inputValue(), '样本  说明\n后续\n比较');
  await field.press('Control+Enter');
  await field.waitFor({ state: 'detached' });
  assert.deepEqual(await lines.allTextContents(), [
    title,
    '样本  说明',
    '后续',
    '比较',
    '第二行',
    '第三行  说明',
    '第四行',
  ]);
  assert.deepEqual(probes, []);

  await button(p, '新建论文').click();
  await p.getByLabel('论文标题').fill(title);
  const manuscript = p.getByLabel('正文（可选）');
  await manuscript.focus();
  await paste(manuscript, { 'text/plain': '第一行\r\n第二行\r\n\t结论\r\n\r\n尾行\n' });
  await button(p, '开始写作').click();
  await p.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '论文正文');
  const before = [title, '第一行', '第二行', '  结论', '', '尾行', ''];
  assert.deepEqual(await lines.allTextContents(), before);
  await lines
    .first()
    .evaluate((el) => getSelection().collapse(el.firstChild.firstChild, el.textContent.length));
  await p.keyboard.press('Enter');
  assert.deepEqual(await lines.allTextContents(), [title, '', ...before.slice(1)]);
  await p.keyboard.press('Delete');
  assert.deepEqual(await lines.allTextContents(), before);
  await p.keyboard.press('Control+z');
  await lines.nth(2).evaluate((el) => getSelection().collapse(el.firstChild.firstChild, 0));
  await p.keyboard.press('Backspace');
  assert.deepEqual(await lines.allTextContents(), before);
  // The original body mark exists even when the file was created with
  // text. Cut-all must be reversible and paste-back must not add a line.
  await p.keyboard.press('Control+a');
  await p.keyboard.press('Control+x');
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), before.join('\n'));
  assert.deepEqual(await lines.allTextContents(), ['', '']);
  await p.keyboard.press('Control+v');
  assert.deepEqual(await lines.allTextContents(), before);
  await p.keyboard.press('Control+z');
  assert.deepEqual(await lines.allTextContents(), ['', '']);
  await p.keyboard.press('Control+z');
  assert.deepEqual(await lines.allTextContents(), before);
  await p.keyboard.press('Control+a');
  await p.keyboard.insertText('新题');
  await p.keyboard.press('Enter');
  await p.keyboard.insertText('正文');
  assert.deepEqual(await lines.allTextContents(), ['新题', '正文']);
  await p.keyboard.press('Control+z');
  await p.keyboard.press('Control+z');
  assert.deepEqual(await lines.allTextContents(), before);
  // A real IME replaces a selection spanning two rows. Chromium can remove
  // the React wrapper during preview, then clone rows for the final breaks.
  const cdp = await p.context().newCDPSession(p);
  async function compose(text) {
    await cdp.send('Input.imeSetComposition', { text: 'ce', selectionStart: 2, selectionEnd: 2 });
    await cdp.send('Input.insertText', { text });
  }
  await body.evaluate((el) => {
    const rows = el.querySelectorAll('.line');
    getSelection().setBaseAndExtent(rows[1].firstChild.firstChild, 1, rows[2].firstChild.firstChild, 2);
  });
  await compose('研究\t观察\r\n新');
  assert.deepEqual(await lines.allTextContents(), [title, '第研究  观察', '新行', ...before.slice(3)]);
  await button(p, '撤销').click();
  assert.deepEqual(await lines.allTextContents(), before);
  await p.evaluate(() => navigator.clipboard.writeText('接着写'));
  await p.keyboard.press('Control+v');
  assert.equal(await lines.nth(1).textContent(), '第接着写一行');
  await p.keyboard.press('Control+z');
  await compose('研究\n\n样本');
  // Firefox dispatches an extra non-composing input after compositionend.
  await body.evaluate((el) =>
    el.dispatchEvent(
      new InputEvent('input', {
        inputType: 'insertCompositionText',
        data: '研究\n\n样本',
        bubbles: true,
      }),
    ),
  );
  await p.keyboard.press('Backspace');
  assert.deepEqual(await lines.allTextContents(), [title, '第研究', '', '样一行', ...before.slice(2)]);
  await cdp.detach();
  await p.keyboard.press('Control+a');
  await paste(body, { 'text/plain': '改后标题\r\n  新稿首行\n\n新稿结尾' });
  assert.deepEqual(await lines.allTextContents(), ['改后标题', '  新稿首行', '', '新稿结尾']);
  assert.equal(await body.locator('h1').textContent(), '改后标题');
  await p.keyboard.press('Control+z');
  assert.equal(await lines.nth(1).textContent(), '第研究');
  await p.keyboard.press('Control+Shift+z');
  assert.equal(await lines.last().textContent(), '新稿结尾');

  // Drops resolve the point under the pointer, not the previous selection.
  const destination = lines.last();
  await destination.scrollIntoViewIfNeeded();
  await destination.evaluate((line) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData('text/plain', '拖入\t内容');
    dataTransfer.setData('text/html', '<b>忽略格式</b>');
    const { left, top, height } = line.firstElementChild.getBoundingClientRect();
    line.dispatchEvent(
      new DragEvent('drop', {
        clientX: left + 1,
        clientY: top + height / 2,
        dataTransfer,
        cancelable: true,
        bubbles: true,
      }),
    );
  });
  assert.deepEqual(await lines.allTextContents(), ['改后标题', '  新稿首行', '', '拖入  内容新稿结尾']);
  await p.keyboard.press('Control+z');
  assert.equal(await lines.last().textContent(), '新稿结尾');

  await lines.last().click();
  await button(p, '表格').click();
  await button(p, '2 行 3 列').click();
  const cells = body.locator('td');
  await paste(body, { 'text/plain': '测量值\r\n' });
  assert.deepEqual(await cells.allTextContents(), ['测量值', '', '', '', '', '']);
  await paste(body, { 'text/plain': '甲\n乙' });
  assert.deepEqual(await cells.allTextContents(), ['测量值', '', '', '', '', '']);
  await p.getByText(/单元格中一次只能粘贴一行/).waitFor();
  await p.keyboard.press('Control+a');
  await paste(body, { 'text/plain': '不能覆盖表格\n丢失数据' });
  await p.keyboard.press('Control+a');
  await p.keyboard.press('Delete');
  assert.deepEqual(await cells.allTextContents(), ['测量值', '', '', '', '', '']);
  assert.equal(await body.locator('h1').textContent(), '改后标题');

  // A pending draft inside a newly added line survives undoing that line.
  // Redo restores the original caret. A save while detached must not use
  // the old caret offset in a shorter neighboring line.
  await button(p, '新建论文').click();
  await p.getByLabel('论文标题').fill(title);
  await p.getByLabel('正文（可选）').fill('短句');
  await button(p, '开始写作').click();
  await p.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '论文正文');
  await selectLine(lines.nth(1));
  await button(p, '打草稿').click();
  const pending = p.getByLabel('草稿内容');
  await pending.fill('新添加的较长内容');
  await button(p, '添加到正文').click();
  await lines.nth(2).evaluate((el) => getSelection().collapse(el.firstChild.firstChild, 5));
  await button(p, '打草稿').click();
  await pending.fill('未完成的说明');
  await button(p, '收起').click();
  await button(p, '撤销').click();
  assert.deepEqual(await lines.allTextContents(), [title, '短句']);
  await button(p, '重做').click();
  await button(p, '继续草稿').click();
  assert.match(await p.locator('.writer-previous').textContent(), /新添加的较│长内容/);
  await button(p, '收起').click();
  await button(p, '撤销').click();
  const detached = await download(p, '保存私人工作稿');

  // Joining added text into the original first line retains its native id.
  // A draft in the prefix must not also move with the suffix.
  await button(p, '新建论文').click();
  await p.getByLabel('论文标题').fill(title);
  await p.getByLabel('正文（可选）').fill('原始正文');
  await button(p, '开始写作').click();
  await p.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '论文正文');
  await lines
    .first()
    .evaluate((el) => getSelection().collapse(el.firstChild.firstChild, el.textContent.length));
  await p.keyboard.press('Enter');
  await p.keyboard.insertText('前置材料');
  await lines.nth(1).evaluate((el) => getSelection().collapse(el.firstChild.firstChild, 1));
  await button(p, '打草稿').click();
  await pending.fill('附注');
  await button(p, '收起').click();
  await body.focus();
  await lines.nth(2).evaluate((el) => getSelection().collapse(el.firstChild.firstChild, 0));
  await p.keyboard.press('Backspace');
  await button(p, '继续草稿').click();
  await button(p, '添加到正文').click();
  assert.deepEqual(await lines.allTextContents(), [title, '前附注置材料原始正文']);
  await p.close();

  const phone = await load(true);
  await button(phone, '打草稿').tap();
  const draft = phone.getByLabel('草稿内容');
  await draft.fill('原稿');
  await draft.selectText();
  await paste(draft, { 'text/plain': '开头\t正文\r\n\r\n结论' });
  assert.equal(await draft.inputValue(), '开头  正文\n\n结论');
  await button(phone, '撤销输入').tap();
  assert.equal(await draft.inputValue(), '原稿');
  await draft.fill('');
  await button(phone, '收起').tap();
  const originalLine = phone.locator('.manuscript .line').nth(3);
  const old = await originalLine.textContent();
  await originalLine.tap();
  await originalLine.evaluate((el) => getSelection().collapse(el.firstElementChild.firstChild, 1));
  await button(phone, '打草稿').tap();
  const keyboard = await phone.context().newCDPSession(phone);
  await keyboard.send('Input.imeSetComposition', { text: 'ce', selectionStart: 2, selectionEnd: 2 });
  await keyboard.send('Input.insertText', { text: '甲\t乙\n丙' });
  await keyboard.detach();
  assert.equal(await draft.inputValue(), '甲  乙\n丙');
  await button(phone, '添加并继续').tap();
  await draft.fill('丁');
  await button(phone, '添加到正文').tap();
  assert.equal(await originalLine.textContent(), old.slice(0, 1) + '甲  乙');
  assert.equal(await phone.locator('.manuscript .line').nth(4).textContent(), '丙丁' + old.slice(1));
  await phone.locator('#open-file').setInputFiles({
    name: '位置变化.paperalong',
    mimeType: 'application/octet-stream',
    buffer: detached,
  });
  await button(phone, '继续草稿').tap();
  assert.equal(await draft.inputValue(), '未完成的说明');
  assert.match(await phone.locator('.writer-previous').textContent(), /原插入位置已变化.*短句│/);
  await button(phone, '添加到正文').tap();
  assert.deepEqual(await phone.locator('.manuscript .line').allTextContents(), [
    title,
    '短句',
    '未完成的说明',
  ]);
  await phone.close();
  assert.equal(requests.length, count);
  console.log('✓ Word paste, line breaks, HTML text, empty caret, selection editor and DOCX round trip');
}
