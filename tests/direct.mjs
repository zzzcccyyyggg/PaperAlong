import assert from 'node:assert/strict';
import { strFromU8, unzipSync, strToU8, zipSync } from 'fflate';
import { readFile } from 'node:fs/promises';

// Address text in the rendered manuscript, even across run boundaries and
// paragraph breaks. Editing must still be driven by browser input events.
async function selectText(node, start, end, next = 0) {
  return node.evaluate(
    (line, [a, b, delta]) => {
      function point(el, offset) {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let part = walker.nextNode(); part; part = walker.nextNode()) {
          if (offset <= part.length) return [part, offset];
          offset -= part.length;
        }
        throw Error('Invalid text offset');
      }
      const lines = [...line.closest('article').querySelectorAll('.line')];
      const last = lines[lines.indexOf(line) + delta];
      const selection = getSelection();
      selection.setBaseAndExtent(...point(line, a), ...point(last, b));
      return selection.toString();
    },
    [start, end, next],
  );
}

export async function checkDirect({ load, button, download, requests, capture }) {
  const p = await load();
  const count = requests.length;
  const hit = (name) => button(p, name).click();
  await p.getByText('test-model').waitFor();
  const field = p.getByRole('textbox', { name: '论文正文' });
  const body = p.locator('article .line');
  const line = body.nth(3);
  const original = await line.textContent();
  const following = await body.nth(4).textContent();
  const lines = await body.count();
  assert.equal(await button(p, '直写').count(), 0);
  // A click clears the example selection and leaves only a caret.
  await line.click();
  await p.locator('.excerpt').waitFor({ state: 'detached' });
  assert.equal(await p.locator('.selection-tools').count(), 0);
  assert.ok(
    await line.evaluate((el) => getSelection().isCollapsed && el.contains(getSelection().focusNode)),
  );
  assert.ok(await field.evaluate((el) => el.isContentEditable && el === document.activeElement));
  await p.keyboard.insertText('现场');
  assert.equal((await line.textContent()).replace('现场', ''), original);
  assert.match(await line.textContent(), /现场/);
  await p.keyboard.press('Control+z');
  assert.equal(await line.textContent(), original);
  await line.click();
  const revision = '本次调查在夏季开展。';
  await selectText(line, 0, original.length);
  await p.keyboard.insertText(revision);
  await body.nth(4).click();
  assert.equal(await line.textContent(), revision);
  assert.equal(await body.nth(4).textContent(), following);
  await hit('撤销');
  assert.equal(await line.textContent(), original);
  await hit('重做');
  assert.equal(await line.textContent(), revision);

  // An empty paragraph remains writable. Enter splits at the current caret
  // and Backspace rejoins the two halves without a dialog or a second click.
  await line.click();
  await selectText(line, 0, revision.length);
  await p.keyboard.press('Backspace');
  assert.equal(await line.textContent(), '');
  const next = '比较夏季树冠覆盖率与热舒适度。';
  await p.keyboard.insertText(next);
  await selectText(line, 4, 4);
  await p.keyboard.press('Enter');
  assert.equal(await line.textContent(), next.slice(0, 4));
  assert.equal(await body.nth(4).textContent(), next.slice(4));
  assert.equal(await body.count(), lines + 1);
  await p.keyboard.press('Backspace');
  assert.equal(await line.textContent(), next);
  assert.equal(await body.count(), lines);
  await p.keyboard.press('Control+z');
  assert.equal(await body.nth(4).textContent(), next.slice(4));
  await p.keyboard.press('Control+Shift+z');
  assert.equal(await line.textContent(), next);

  // Select from the middle of one original paragraph into the next.
  await line.click();
  await selectText(line, 2, 4, 1);
  await p.keyboard.insertText('不同季节的');
  assert.equal(await line.textContent(), '比较不同季节的' + following.slice(4));
  assert.equal(await body.count(), lines - 1);
  await hit('记录');
  await p.locator('.records .switch button').filter({ hasText: '修改记录' }).click();
  await p.getByText('原文已合并或删除', { exact: true }).waitFor();
  await hit('AI 助手');
  await hit('撤销');
  assert.equal(await line.textContent(), next);
  assert.equal(await body.nth(4).textContent(), following);
  await line.click();
  await selectText(line, 2, 4, 1);
  await field.evaluate((el) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', '街道。\r\n本次调查');
    clipboardData.setData('text/html', '<b>不要导入粘贴来源的 HTML</b>');
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  assert.equal(await line.textContent(), '比较街道。');
  assert.equal(await body.nth(4).textContent(), '本次调查' + following.slice(4));
  assert.equal(await body.count(), lines);
  await hit('撤销');
  assert.equal(await line.textContent(), next);
  assert.equal(await body.nth(4).textContent(), following);
  const doc = await download(p, '下载带修订标记的 Word 副本');
  const xml = strFromU8(unzipSync(new Uint8Array(doc))['word/document.xml']);
  assert.match(xml, /w:ins/);
  assert.match(xml, /w:delText/);
  await line.click();
  assert.equal(await selectText(line, 2, 4), '夏季');
  await hit('问 AI');
  const ai = p.getByRole('dialog', { name: '选文助手' });
  assert.equal(await ai.locator('blockquote').textContent(), '夏季');
  await hit('关闭选文助手');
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
  // The model receives exactly the highlighted text (one LF per break).
  // Accepting the two-line reply must preserve both unselected ends.
  await line.click();
  await selectText(line, 2, 4, 1);
  await hit('润色');
  const quote = next.slice(2) + '\n' + following.slice(0, 4);
  assert.equal(await ai.locator('blockquote').textContent(), quote);
  await input.fill('保留两段，调整衔接');
  await hit('发送选文');
  await button(ai, '采纳').waitFor();
  assert.equal(JSON.parse(requests.at(-1).messages.at(-1).content).选文, quote);
  assert.equal(await line.textContent(), next);
  assert.equal(await body.nth(4).textContent(), following);
  await capture(p, 'selection-across');
  await hit('采纳');
  assert.equal(await line.textContent(), '比较街道树荫与步行体验。');
  assert.equal(await body.nth(4).textContent(), '问卷结果' + following.slice(4));
  assert.equal(await body.count(), lines);
  await hit('撤销');
  assert.equal(await line.textContent(), next);
  assert.equal(await body.nth(4).textContent(), following);
  assert.equal(requests.length, count + 3);
  // A suggestion may add or remove a paragraph break inside the selection.
  // Stub only these two replies and compare the entire document after undo.
  const before = await body.allTextContents();
  for (const change of [
    {
      instruction: '将比较和后续分析分开写',
      end: 10,
      followingLines: 0,
      quote: '夏季树冠覆盖率与',
      answer: '夏季的树冠覆盖率。\n随后分析',
      result: ['比较夏季的树冠覆盖率。', '随后分析热舒适度。', following],
    },
    {
      instruction: '合并表述',
      end: 6,
      followingLines: 1,
      quote: next.slice(2) + '\n' + following.slice(0, 6),
      answer: '不同街道的树冠覆盖率时发现',
      result: ['比较不同街道的树冠覆盖率时发现' + following.slice(6)],
    },
  ]) {
    await line.click();
    await selectText(line, 2, change.end, change.followingLines);
    await hit('润色');
    assert.equal(await ai.locator('blockquote').textContent(), change.quote);
    await input.fill(change.instruction);
    await p.route('**/api/assist', (route) => route.fulfill({ json: { answer: change.answer } }), {
      times: 1,
    });
    const sent = p.waitForRequest('**/api/assist');
    await hit('发送选文');
    assert.equal((await sent).postDataJSON().text, change.quote);
    const accept = button(ai, '采纳');
    await accept.waitFor();
    assert.ok(await accept.isEnabled());
    assert.deepEqual(await body.allTextContents(), before);
    await accept.click();
    assert.deepEqual(await body.allTextContents(), [
      ...before.slice(0, 3),
      ...change.result,
      ...before.slice(5),
    ]);
    await hit('撤销');
    assert.deepEqual(await body.allTextContents(), before);
  }
  assert.equal(requests.length, count + 3);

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
  await sample.click();
  await selectText(sample, 1, 5);
  await p.locator('.excerpt p').getByText('木生长指', { exact: true }).waitFor({ state: 'attached' });
  await selectText(sample, 2, 4);
  await p.keyboard.insertText('高度');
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

  const mobileLines = m.locator('article .line');
  const para = mobileLines.nth(3);
  await para.tap();
  await m.locator('.touch-tools').waitFor({ state: 'detached' });
  assert.ok(
    await para.evaluate((el) => getSelection().isCollapsed && el.contains(getSelection().focusNode)),
  );
  // Exercise a real Chromium IME session. Interim phonetic input must not
  // survive on its own in the manuscript or in the undo history.
  const cdp = await m.context().newCDPSession(m);
  await cdp.send('Input.imeSetComposition', { text: 'guan', selectionStart: 4, selectionEnd: 4 });
  await cdp.send('Input.imeSetComposition', { text: 'guancha', selectionStart: 7, selectionEnd: 7 });
  await cdp.send('Input.insertText', { text: '观察' });
  await cdp.detach();
  assert.match(await para.textContent(), /观察/);
  assert.equal((await para.textContent()).replace('观察', ''), original);
  await m.keyboard.press('Control+z');
  assert.equal(await para.textContent(), original);
  await para.tap();
  await selectText(para, 0, original.length);
  await m.keyboard.insertText(revision);
  assert.equal(await para.textContent(), revision);
  await m.keyboard.press('Enter');
  await m.keyboard.insertText('补充说明。');
  assert.equal(await mobileLines.nth(4).textContent(), '补充说明。');
  assert.equal(requests.length, count + 3);

  // The same cross-paragraph selection can be discussed on a phone.
  await selectText(para, 4, 2, 1);
  await tap('选文助手');
  const mobileQuote = revision.slice(4) + '\n补充';
  assert.equal(await card.locator('blockquote').textContent(), mobileQuote);
  await tap('提问');
  await m.getByLabel('选文要求').fill('讨论证据');
  await tap('发送选文');
  await card.getByText('这项研究只能说明相关性。').waitFor();
  assert.equal(JSON.parse(requests.at(-1).messages.at(-1).content).选文, mobileQuote);
  await tap('关闭选文助手');
  assert.equal(await para.textContent(), revision);
  assert.equal(await mobileLines.nth(4).textContent(), '补充说明。');
  assert.equal(requests.length, count + 4);
  await m.locator('#open-file').setInputFiles({
    name: '理论.tex',
    mimeType: 'text/plain',
    buffer: Buffer.from('观测条件 $x+y$。\n记录人群。'),
  });
  await m.getByText('理论.tex').waitFor();
  const formula = mobileLines.first();
  await formula.locator('[data-start="0"]').tap();
  await selectText(formula, 0, 2);
  await m.keyboard.insertText('实验');
  assert.match(await formula.textContent(), /^实验条件/);
  assert.ok(await formula.locator('.katex').first().isVisible());
  await formula.evaluate((el) => getSelection().selectAllChildren(el));
  await m.keyboard.insertText('不应覆盖公式。');
  assert.match(await formula.textContent(), /^实验条件/);
  assert.ok(await formula.locator('.katex').first().isVisible());
  const plain = mobileLines.nth(1);
  await plain.tap();
  await selectText(plain, 0, '记录人群。'.length);
  await m.keyboard.insertText('记录\\cmd。');
  assert.equal(await plain.textContent(), '记录人群。');
  await tap('源码');
  assert.equal(await m.locator('.source').textContent(), '实验条件 $x+y$。\n记录人群。');
  await m.close();
  console.log(
    '✓ continuous typing, split, merge, cross-paragraph paste, native revisions, Word styles, AI, mobile IME and protected TeX',
  );
}
