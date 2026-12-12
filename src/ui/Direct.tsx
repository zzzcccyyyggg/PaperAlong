import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import { Check, ChevronDown, ChevronUp, PenLine, Sparkles, X } from 'lucide-react';
import { checkCandidate, MAX_SELECTION, type RunStyle, type Span, type Target } from '../document/model';
import type { WritingDraft } from '../workspace/drafts';
import './direct.css';

export function runStyle(s?: RunStyle): CSSProperties | undefined {
  if (!s) return;
  return {
    fontWeight: s.bold ? 'bold' : undefined,
    fontStyle: s.italic ? 'italic' : undefined,
    fontSynthesis: s.bold || s.italic ? 'weight style' : undefined,
    textDecoration:
      [s.underline && 'underline', s.strike && 'line-through'].filter(Boolean).join(' ') || undefined,
    verticalAlign: s.vertical,
    fontSize: s.vertical ? '0.78em' : undefined,
    lineHeight: s.vertical ? 0 : undefined,
  };
}

export type Typing = {
  target: Target;
  offset: number;
  value: string;
  range?: Span;
  composing?: boolean;
};

export type DirectEditor = {
  typing: Typing;
  change: (draft: WritingDraft) => void;
  compose: (active: boolean) => void;
  move: (delta: -1 | 1) => void;
  finish: (action: 'done' | 'cancel' | 'ask' | 'append') => void;
  tip: (message: string) => void;
  append: boolean;
  prev: boolean;
  next: boolean;
};

function selected(el: HTMLElement) {
  const sel = window.getSelection();
  if (!sel?.rangeCount) return;
  const r = sel.getRangeAt(0);
  if (!el.contains(r.commonAncestorContainer)) return;
  const before = r.cloneRange();
  before.selectNodeContents(el);
  before.setEnd(r.startContainer, r.startOffset);
  const start = before.toString().length;
  return { start, end: start + r.toString().length };
}

// The browser owns this subtree for one paragraph edit. Never reconcile text
// nodes under an active input method or replace the native undo stack.
export function DirectInput({ typing, change, compose, move, finish, tip, append }: DirectEditor) {
  const ref = useRef<HTMLSpanElement>(null);
  const composing = useRef(false);
  const { target, offset } = typing;
  const { block } = target;
  const actions = useRef({ change, finish, tip, append });
  useLayoutEffect(() => {
    actions.current = { change, finish, tip, append };
  });
  useLayoutEffect(() => {
    const el = ref.current!;
    let start = 0;
    function text(to: number, style?: RunStyle) {
      if (to <= start) return;
      const span = document.createElement('span');
      Object.assign(span.style, runStyle(style));
      span.textContent = block.text.slice(start, to);
      el.append(span);
      start = to;
    }
    for (const s of block.styles ?? []) {
      text(s.start);
      text(s.end, s);
    }
    text(block.text.length);
    el.focus({ preventScroll: true });
    let at = offset;
    for (const child of el.children) {
      const length = child.textContent!.length;
      if (at <= length) {
        window.getSelection()?.collapse(child.firstChild!, at);
        break;
      }
      at -= length;
    }
    const viewport = window.visualViewport;
    function reveal() {
      const area = el.closest('.reading');
      const sel = window.getSelection();
      if (!area || !sel?.rangeCount || !sel.isCollapsed || !el.contains(sel.focusNode)) return;
      const caret = sel.getRangeAt(0).getBoundingClientRect();
      if (!caret.height) return;
      const rect = area.getBoundingClientRect();
      const top = Math.max(rect.top, viewport?.offsetTop ?? 0) + 12;
      const bottom =
        Math.min(rect.bottom, (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight)) -
        (matchMedia('(max-width:850px)').matches ? 76 : 16);
      if (caret.top < top) area.scrollBy(0, caret.top - top);
      else if (caret.bottom > bottom) area.scrollBy(0, caret.bottom - bottom);
    }
    function sync() {
      if (composing.current) return;
      const range = selected(el);
      if (!range) return;
      const value = el.textContent ?? '';
      actions.current.change({ target, value, ...range });
      reveal();
    }
    function before(e: InputEvent) {
      if (e.isComposing || composing.current) return;
      if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
        e.preventDefault();
        const r = selected(el);
        if (r && r.start === el.textContent?.length && actions.current.append)
          actions.current.finish('append');
        else actions.current.tip('在段末按回车可加段，按 Ctrl / ⌘ + Enter 完成修改');
      }
    }
    el.addEventListener('beforeinput', before);
    document.addEventListener('selectionchange', sync);
    viewport?.addEventListener('resize', reveal);
    viewport?.addEventListener('scroll', reveal);
    reveal();
    return () => {
      el.removeEventListener('beforeinput', before);
      document.removeEventListener('selectionchange', sync);
      viewport?.removeEventListener('resize', reveal);
      viewport?.removeEventListener('scroll', reveal);
      el.replaceChildren();
    };
  }, [target, offset, block]);
  function update() {
    const el = ref.current!;
    const value = el.textContent ?? '';
    const range = selected(el) ?? { start: value.length, end: value.length };
    change({ target, value, ...range });
  }
  return (
    <span
      className="direct-input"
      role="textbox"
      aria-label="直写正文"
      aria-multiline="false"
      contentEditable="plaintext-only"
      ref={ref}
      onCompositionStart={() => {
        composing.current = true;
        compose(true);
      }}
      onCompositionEnd={() => {
        composing.current = false;
        compose(false);
        update();
      }}
      onInput={() => {
        if (!composing.current) update();
      }}
      onDrop={(e) => {
        e.stopPropagation();
        e.preventDefault();
      }}
      onDragStart={(e) => e.preventDefault()}
      onPaste={(e) => {
        const value = e.clipboardData.getData('text/plain');
        if (/[\r\n\u2028\u2029]/u.test(value) || value.length > MAX_SELECTION * 2) {
          e.preventDefault();
          tip('直写一次修改一段，多段文字请用「加段」粘贴');
        }
      }}
      onKeyDown={(e) => {
        if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          finish('cancel');
        }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          finish('done');
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
          e.preventDefault();
          finish('ask');
        }
        if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          move(e.shiftKey ? -1 : 1);
        }
      }}
    />
  );
}

export function DirectBar({ editor, status }: { editor: DirectEditor; status?: string }) {
  const {
    typing: { target, value, range },
    move,
    finish,
    prev,
    next,
  } = editor;
  const issue = checkCandidate(target, value);
  const blocked = !!issue || editor.typing.composing;
  return (
    <div
      className="direct-bar"
      onMouseDown={(e) => {
        if (!editor.typing.composing) e.preventDefault();
      }}
    >
      <span className="direct-label">
        <PenLine />
        直写
      </span>
      <span className="direct-hint">{status || '切段时应用 · Tab 跳到下一段'}</span>
      {issue && (
        <span className="direct-error" role="alert">
          {issue}
        </span>
      )}
      <button
        aria-label="直写上一段"
        title="上一段 (Shift+Tab)"
        disabled={blocked || !prev}
        onClick={() => move(-1)}
      >
        <ChevronUp />
      </button>
      <button
        aria-label="直写下一段"
        title="下一段 (Tab)"
        disabled={blocked || !next}
        onClick={() => move(1)}
      >
        <ChevronDown />
      </button>
      <button
        className="direct-ask"
        title="应用改动后问 AI (Ctrl+K)"
        disabled={blocked}
        onClick={() => finish('ask')}
      >
        <Sparkles />
        {value !== target.original ? '应用并提问' : range ? '问选文' : '问 AI'}
      </button>
      <button
        disabled={editor.typing.composing}
        onClick={() => finish('cancel')}
        title="取消这次输入 (Esc)"
      >
        <X />
        取消
      </button>
      <button
        className="main-btn"
        onClick={() => finish('done')}
        disabled={blocked}
        title="应用修改 (Ctrl+Enter)"
      >
        <Check />
        完成
      </button>
    </div>
  );
}
