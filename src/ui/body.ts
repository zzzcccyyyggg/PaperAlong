import type { Block, Target } from '../document/model';
import type { Passage } from '../document/passage';
import { cellText, normalizePaste, pasteText } from './paste';
import { characterAt } from '../document/characters';

export type Caret = { block: Block; offset: number };
type Position = { node: Node; offset: number };
type Location = Pick<AbstractRange, 'startContainer' | 'startOffset' | 'endContainer' | 'endOffset'>;

// UTF-16 offsets match DOM Range. A rendered formula or field can occupy
// many DOM nodes while representing a single protected unit in the model.
function point(
  root: HTMLElement,
  blocks: Block[],
  node: Node,
  n: number,
  end: boolean,
): Caret | undefined {
  if (!root.contains(node)) return;
  const el = node instanceof Element ? node : node.parentElement;
  const box = el?.closest<HTMLElement>('[data-block]');
  if (!box) {
    // Select all, triple-click and browser word deletion can end on a
    // container boundary instead of a text node.
    if (!el || el !== node) return;
    const edge = new Range();
    edge.setStart(node, n);
    edge.collapse(true);
    const lines = root.querySelectorAll<HTMLElement>('[data-block]');
    for (const line of end ? Array.from(lines).reverse() : lines) {
      if (edge.comparePoint(line, 0) === (end ? -1 : 1)) {
        const block = blocks.find((b) => b.id === line.dataset.block);
        if (block) return { block, offset: end ? block.text.length : 0 };
      }
    }
    return;
  }
  const block = blocks.find((b) => b.id === box.dataset.block);
  if (!block) return;
  // On an empty line the selection may be on the placeholder BR itself.
  if (!block.text) return { block, offset: 0 };
  if (node === box)
    return { block, offset: Number(box.children[n]?.getAttribute('data-start') ?? block.text.length) };
  const part = el?.closest<HTMLElement>('[data-start]');
  if (!part) return;
  const start = Number(part.dataset.start);
  const offset = part.dataset.guard
    ? end
      ? Number(part.dataset.end)
      : start
    : node.nodeType === Node.TEXT_NODE
      ? start + n
      : n
        ? Number(part.dataset.end)
        : start;
  return { block, offset };
}

export function passageAt(root: HTMLElement, blocks: Block[], range?: Location): Passage | undefined {
  if (!range) {
    const sel = getSelection();
    if (!sel?.rangeCount) return;
    range = sel.getRangeAt(0);
  }
  const collapsed = range.startContainer === range.endContainer && range.startOffset === range.endOffset;
  const a =
    point(root, blocks, range.startContainer, range.startOffset, false) ??
    (collapsed ? point(root, blocks, range.startContainer, range.startOffset, true) : undefined);
  const b = collapsed ? a : point(root, blocks, range.endContainer, range.endOffset, true);
  if (!a || !b) return;
  const first = blocks.indexOf(a.block),
    last = blocks.indexOf(b.block);
  if (last < first || (first === last && a.offset > b.offset)) return;
  return {
    first: a.block,
    last: b.block,
    start: a.offset,
    end: b.offset,
    blocks: blocks.slice(first, last + 1),
  };
}

function position(root: HTMLElement, block: Block, at: number): Position | undefined {
  const line = root.querySelector<HTMLElement>('[data-block="' + CSS.escape(block.id) + '"]');
  if (!line) return;
  const parts = line.querySelectorAll<HTMLElement>('[data-start]');
  for (const [i, part] of parts.entries()) {
    const start = Number(part.dataset.start),
      end = Number(part.dataset.end);
    if (at < start || at > end) continue;
    if (part.dataset.guard || part.classList.contains('citation-marker')) {
      if (at === end && parts[i + 1] && !parts[i + 1].dataset.guard) continue;
      return { node: line, offset: at === start ? i : i + 1 };
    }
    if (part.firstChild && at - start <= (part.firstChild.textContent?.length ?? 0)) {
      return { node: part.firstChild, offset: at - start };
    }
  }
  return { node: line, offset: 0 };
}

export function textRange(root: HTMLElement, target: Target) {
  const { first, start, last, end } = target.passage ?? {
    first: target.block,
    last: target.block,
    ...target,
  };
  const a = position(root, first, start),
    b = position(root, last, end);
  if (!a || !b) return;
  const r = new Range();
  r.setStart(a.node, a.offset);
  r.setEnd(b.node, b.offset);
  return r;
}

export function reveal(root: HTMLElement) {
  const viewport = window.visualViewport;
  const area = root.closest('.reading');
  const sel = getSelection();
  if (!area || !sel?.rangeCount || !sel.isCollapsed || !root.contains(sel.focusNode)) return;
  let caret = sel.getRangeAt(0).getBoundingClientRect();
  if (!caret.height && sel.focusNode instanceof Element) caret = sel.focusNode.getBoundingClientRect();
  if (!caret.height) return;
  const rect = area.getBoundingClientRect();
  if (caret.left < rect.left + 8) area.scrollBy(caret.left - rect.left - 14, 0);
  else if (caret.right > rect.right - 8) area.scrollBy(caret.right - rect.right + 14, 0);
  const top = Math.max(rect.top, viewport?.offsetTop ?? 0) + 12;
  const bottom =
    Math.min(rect.bottom, (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight)) -
    (matchMedia('(max-width:850px)').matches ? 80 : 16);
  if (caret.top < top) area.scrollBy(0, caret.top - top);
  else if (caret.bottom > bottom) area.scrollBy(0, caret.bottom - bottom);
}

export function moveCaret(root: HTMLElement, { block, offset }: Caret) {
  const pos = position(root, block, offset);
  if (!pos) return;
  root.focus({ preventScroll: true });
  getSelection()?.collapse(pos.node, pos.offset);
  reveal(root);
}

function deletion(blocks: Block[], p: Passage, back: boolean): Passage | undefined {
  const { first, start, end, last } = p;
  if (first !== last || start !== end) return p;
  const segment = characterAt(first.text, back ? start - 1 : start);
  if (segment) return { ...p, ...segment };
  const sibling = blocks[blocks.indexOf(first) + (back ? -1 : 1)];
  if (!sibling) return;
  return back
    ? { ...p, first: sibling, start: sibling.text.length, blocks: [sibling, first] }
    : { ...p, last: sibling, end: 0, blocks: [first, sibling] };
}

export type Editing = {
  replace: (p: Passage, value: string, typing: boolean) => Caret;
  history: (undo: boolean) => Caret | undefined;
  tip: (text: string) => void;
  ime: { current: boolean };
};

export function bindBody(
  root: HTMLElement,
  blocks: Block[],
  actions: () => Editing,
  redraw: (block?: Block) => void,
) {
  let composition: Passage | undefined;
  let splitComposition = false;
  let native: { range: Passage; text: string } | undefined;
  const { ime } = actions();
  const selection = () => passageAt(root, blocks);

  function restore(p?: Passage) {
    // Across blocks the browser may have joined or removed paragraph nodes.
    const line =
      p && p.first === p.last && root.querySelector('[data-block="' + CSS.escape(p.first.id) + '"]');
    redraw(line && line.parentElement && p ? p.first : undefined);
  }
  function edit(
    p: Passage | undefined,
    text: string,
    typing = false,
    mutated: false | 'line' | 'body' = false,
  ) {
    let caret: Caret | undefined;
    if (mutated) restore(mutated === 'body' || text.includes('\n') ? undefined : p);
    if (!p) return;
    try {
      caret = actions().replace(p, text, typing);
    } catch (e) {
      actions().tip(e instanceof Error ? e.message : '无法修改所选内容');
      if (mutated) caret = { block: p.first, offset: p.start };
    }
    if (caret) moveCaret(root, caret);
  }
  function history(undo: boolean) {
    const caret = actions().history(undo);
    if (caret) moveCaret(root, caret);
  }

  function pasted(p: Passage | undefined, transfer: DataTransfer | null, data?: string | null) {
    const value = pasteText(transfer, data);
    const singleCell = p?.first.cell && p.first === p.last;
    const text = singleCell ? cellText(value) : value;
    if (!p) actions().tip('请先在正文中点选粘贴位置。');
    else if (!text) actions().tip('剪贴板中没有可粘贴的文字。');
    else if (singleCell && text.includes('\n'))
      actions().tip('单元格中一次只能粘贴一行文字，原内容已保留。');
    else return text;
  }

  function before(e: InputEvent) {
    if (ime.current || e.isComposing || e.inputType === 'insertCompositionText') return;
    const type = e.inputType;
    if (e.cancelable) e.preventDefault();
    if (type === 'historyUndo' || type === 'historyRedo') return history(type === 'historyUndo');
    const pasting = [
      'insertFromPaste',
      'insertFromPasteAsQuotation',
      'insertFromYank',
      'insertFromDrop',
    ].includes(type);
    let p = selection();
    if (pasting) {
      const range = e.getTargetRanges?.()[0];
      if (range) p = passageAt(root, blocks, range) ?? p;
      const text = pasted(p, e.dataTransfer, e.data);
      if (!p || !text) return;
      if (!e.cancelable) native = { range: p, text };
      else edit(p, text);
      return;
    }
    if (!p) return;
    let text: string;
    let typing = false;
    if (type === 'insertParagraph' || type === 'insertLineBreak') text = '\n';
    else if (type.startsWith('delete')) {
      text = '';
      if (type === 'deleteContentBackward' || type === 'deleteContentForward') {
        p = deletion(blocks, p, type === 'deleteContentBackward');
        typing = true;
      } else {
        const range = e.getTargetRanges?.()[0];
        if (range) p = passageAt(root, blocks, range);
      }
    } else if (type === 'insertText' || type === 'insertReplacementText') {
      text = normalizePaste(e.dataTransfer?.getData('text/plain') || e.data || '');
      if (!text) return;
      const range = e.getTargetRanges?.()[0];
      if (range && type === 'insertReplacementText') p = passageAt(root, blocks, range);
      typing = type === 'insertText' && !text.includes('\n');
    } else return;
    if (!p) return;
    if (!e.cancelable) native = { range: p, text };
    else edit(p, text, typing);
  }

  // IMEs own the DOM until commit. Recreate the editable subtree on
  // compositionend before applying one model transaction (including cancel).
  function start() {
    ime.current = true;
    splitComposition = false;
    composition = selection();
  }
  function update(e: CompositionEvent) {
    // A multiline IME preview can clone the paragraph in the editable DOM.
    // Even if the candidate is then cancelled, remount the entire subtree.
    if (/[\r\n]/u.test(e.data)) splitComposition = true;
  }
  function end(e: CompositionEvent) {
    ime.current = false;
    const p = composition;
    composition = undefined;
    native = undefined;
    const text = normalizePaste(e.data || '');
    const changed = splitComposition ? 'body' : 'line';
    splitComposition = false;
    if (text) edit(p, text, false, changed);
    else {
      restore(changed === 'body' ? undefined : p);
      if (p) moveCaret(root, { block: p.first, offset: p.start });
    }
  }
  function input(e: InputEvent) {
    // Firefox sends its final input *after* compositionend with isComposing
    // already false. The commit has restored the DOM and placed the caret.
    if (ime.current || e.isComposing || e.inputType === 'insertCompositionText') return;
    const pending = native;
    native = undefined;
    if (pending) edit(pending.range, pending.text, false, 'line');
    else redraw();
  }
  function paste(e: ClipboardEvent) {
    // Some keyboards only provide the text in the following beforeinput.
    if (!e.clipboardData?.types.length) return;
    e.preventDefault();
    if (ime.current) return actions().tip('请先确认输入法中的文字，再粘贴。');
    const p = selection();
    const text = pasted(p, e.clipboardData);
    if (text) edit(p, text);
  }
  function drag(e: DragEvent) {
    const data = e.dataTransfer;
    if (
      !data ||
      data.types.includes('Files') ||
      !data.types.some((type) => type === 'text/plain' || type === 'text/html')
    )
      return;
    // A drag copies prose. Never delete the source first: the destination
    // might be read-only, inside a table or beyond the length limit.
    e.preventDefault();
    data.dropEffect = 'copy';
    if (e.type !== 'drop') return;
    if (ime.current) return actions().tip('请先确认输入法中的文字，再拖入。');
    const at = document.caretPositionFromPoint?.(e.clientX, e.clientY);
    const range = at
      ? {
          startContainer: at.offsetNode,
          endContainer: at.offsetNode,
          startOffset: at.offset,
          endOffset: at.offset,
        }
      : document.caretRangeFromPoint?.(e.clientX, e.clientY);
    const p = range && passageAt(root, blocks, range);
    if (!p) return actions().tip('请将文字拖到正文的插入位置。');
    const text = pasted(p, data);
    if (text) edit(p, text);
  }
  function clipboard(e: ClipboardEvent) {
    const p = selection();
    if (!p || !e.clipboardData || ime.current) return;
    const { first, last, start, end } = p;
    if (first === last && start === end) return;
    // A plain-text copy uses one newline between paragraphs, regardless of
    // the browser's visual margins. Never expose field internals.
    const text = p.blocks
      .map((b) => {
        const from = b === first ? start : 0,
          to = b === last ? end : b.text.length;
        let value = b.text.slice(from, to);
        for (const g of b.guards.slice().reverse()) {
          if (g.start >= from && g.end <= to)
            value = value.slice(0, g.start - from) + g.label + value.slice(g.end - from);
        }
        return value;
      })
      .join('\n');
    e.preventDefault();
    e.clipboardData.setData('text/plain', text);
    if (e.type === 'cut') edit(p, '');
  }
  function key(e: KeyboardEvent) {
    if (ime.current || e.isComposing || e.keyCode === 229) return;
    if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
      e.preventDefault();
      history(e.key.toLowerCase() === 'z' && !e.shiftKey);
    }
  }
  const viewport = window.visualViewport;
  const scroll = () => reveal(root);
  const events = {
    beforeinput: before,
    input,
    compositionstart: start,
    compositionupdate: update,
    compositionend: end,
    paste,
    dragover: drag,
    drop: drag,
    copy: clipboard,
    cut: clipboard,
    keydown: key,
  };
  for (const [name, fn] of Object.entries(events)) root.addEventListener(name, fn as EventListener);
  viewport?.addEventListener('resize', scroll);
  viewport?.addEventListener('scroll', scroll);
  return () => {
    ime.current = false;
    for (const [name, fn] of Object.entries(events)) root.removeEventListener(name, fn as EventListener);
    viewport?.removeEventListener('resize', scroll);
    viewport?.removeEventListener('scroll', scroll);
  };
}
