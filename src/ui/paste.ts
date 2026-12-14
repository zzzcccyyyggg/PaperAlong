import type { ChangeEvent, ClipboardEvent, CompositionEvent } from 'react';
import { proseSpacing } from '../document/spacing';

export function normalizePaste(text: string, limit?: number) {
  return proseSpacing(text.replace(/[\u0000-\u0008\u000e-\u001f\u007f\ufffc]/gu, ''), limit);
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

// Word and spreadsheets often put a row delimiter after one copied value.
// Only drop that final delimiter. Real multiline content must still be checked.
export function cellText(text: string) {
  return /^[^\n]+\n$/u.test(text) ? text.slice(0, -1) : text;
}

type Field = HTMLTextAreaElement | HTMLInputElement;
function fieldText(area: Field, input: string) {
  return area instanceof HTMLInputElement ? input.replace(/\n+/gu, ' ') : input;
}

// Keyboard clipboards and dictation sometimes commit via the IME without
// firing paste. Normalize only after commit and map both selection offsets.
export function committedText(area: Field, composing = false) {
  const { value, selectionStart, selectionEnd, selectionDirection } = area;
  if (composing) return value;
  const expanded = fieldText(area, normalizePaste(value));
  const compact = area.maxLength >= 0 && expanded.length > area.maxLength;
  const clean = (s: string) => fieldText(area, normalizePaste(s, compact ? 0 : undefined));
  const text = compact ? clean(value) : expanded;
  if (text !== value) {
    area.value = text;
    if (selectionStart != null && selectionEnd != null)
      area.setSelectionRange(
        clean(value.slice(0, selectionStart)).length,
        clean(value.slice(0, selectionEnd)).length,
        selectionDirection ?? 'none',
      );
  }
  return text;
}

// Keep ordinary textarea pastes native. For Word control characters or
// HTML-only input, replace just the selection and notify the controlled field.
export function pasteIntoField(e: ClipboardEvent<Field>, cell = false) {
  if (!e.clipboardData) return;
  const area = e.currentTarget;
  const { selectionStart, selectionEnd } = area;
  if (selectionStart == null || selectionEnd == null) return;
  const value = pasteText(e.clipboardData);
  const text = cell ? cellText(value) : fieldText(area, value);
  const length = area.value.length - (selectionEnd - selectionStart) + text.length;
  if (!text || (area.maxLength >= 0 && length > area.maxLength)) {
    e.preventDefault();
    area.setCustomValidity(
      text ? '文字过长，此处最多可输入 ' + area.maxLength + ' 字。' : '剪贴板中没有可粘贴的文字。',
    );
    area.reportValidity();
    area.setCustomValidity('');
    return;
  }
  if (text === e.clipboardData.getData('text/plain').replace(/\r\n?/gu, '\n')) return;
  e.preventDefault();
  // setRangeText alone bypasses native undo. Use the browser's plain-text
  // editing transaction where available, only in the focused field.
  if (document.activeElement === area && document.execCommand?.('insertText', false, text)) return;
  area.setRangeText(text, selectionStart, selectionEnd, 'end');
  area.dispatchEvent(
    new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: text }),
  );
}

export function manuscriptField(set: (text: string) => void, cell = false) {
  return {
    onPaste: (e: ClipboardEvent<Field>) => pasteIntoField(e, cell),
    onChange: (e: ChangeEvent<Field>) =>
      set(committedText(e.currentTarget, (e.nativeEvent as InputEvent).isComposing)),
    onCompositionEnd: (e: CompositionEvent<Field>) => set(committedText(e.currentTarget)),
  };
}
