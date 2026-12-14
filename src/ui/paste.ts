import type { ClipboardEvent } from 'react';

// Word uses VT for a soft return and FF for a page break. The document
// model stores line breaks structurally and cannot store raw control codes.
export function normalizePaste(text: string) {
  return text
    .replace(/\r\n?|[\v\f\u0085\u2028\u2029]/gu, '\n')
    .replace(/\t/gu, '  ')
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f\ufffc]/gu, '');
}

const blocks = /^(P|DIV|LI|H[1-6]|TR|BLOCKQUOTE|PRE|SECTION|ARTICLE)$/u;

// Some clipboard managers supply only HTML. Keep the fragment inert (even
// images must not load) and never insert any of its nodes into the editor.
function htmlText(html: string) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const lines: string[] = [];
  let line = '';
  function flush() {
    lines.push(line);
    line = '';
  }
  function visit(node: Node, pre = false) {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.textContent ?? '';
      if (pre || line || value.trim()) line += pre ? value : value.replace(/[\r\n\t ]+/gu, ' ');
      return;
    }
    if (
      !(node instanceof Element) ||
      node.matches('script,style,noscript,template,head,title,iframe,object,svg,img,[hidden]') ||
      (node instanceof HTMLElement &&
        (node.style.display === 'none' || node.style.visibility === 'hidden'))
    )
      return;
    const tag = node.tagName;
    if (tag === 'BR') return flush();
    const block = blocks.test(tag);
    if (block && line) flush();
    const start = lines.length;
    if ((tag === 'TD' || tag === 'TH') && line) line += '\t';
    for (const child of node.childNodes) visit(child, pre || tag === 'PRE');
    if (block && (line || (tag === 'P' && start === lines.length))) flush();
  }
  for (const child of template.content.childNodes) visit(child);
  if (line) flush();
  return lines.join('\n');
}

export function pasteText(transfer: DataTransfer | null, data?: string | null) {
  const plain = normalizePaste(transfer?.getData('text/plain') || data || '');
  if (plain) return plain;
  const html = transfer?.getData('text/html');
  return html ? normalizePaste(htmlText(html)) : '';
}

// Keep ordinary textarea pastes native. For Word control characters or
// HTML-only input, replace just the selection and notify the controlled field.
export function pasteIntoField(e: ClipboardEvent<HTMLTextAreaElement>) {
  if (!e.clipboardData) return;
  const area = e.currentTarget;
  const text = pasteText(e.clipboardData);
  const length = area.value.length - (area.selectionEnd - area.selectionStart) + text.length;
  if (area.maxLength >= 0 && length > area.maxLength) {
    e.preventDefault();
    area.setCustomValidity('文字过长，此处最多可输入 ' + area.maxLength + ' 字。');
    area.reportValidity();
    area.setCustomValidity('');
    return;
  }
  if (text === e.clipboardData.getData('text/plain').replace(/\r\n?/gu, '\n')) return;
  e.preventDefault();
  if (!text) return;
  area.setRangeText(text, area.selectionStart, area.selectionEnd, 'end');
  area.dispatchEvent(
    new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: text }),
  );
}
