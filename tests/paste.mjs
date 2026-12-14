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
  await phone.close();
  assert.equal(requests.length, count);
  console.log('✓ Word paste, line breaks, HTML text, empty caret, selection editor and DOCX round trip');
}
