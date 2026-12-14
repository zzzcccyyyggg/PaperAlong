import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, LockKeyhole, Redo2, Undo2 } from 'lucide-react';
import type { Target } from '../document/model';
import { WritingHistory } from './writingHistory';
import { pasteIntoField } from './paste';
import './writer.css';

// Use the textarea's wrapping width and a single span covering the remaining
// text. Measuring a single UTF-16 unit can split an emoji or a combining mark.
function reveal(field: HTMLTextAreaElement) {
  if (!field.clientHeight || field.scrollHeight <= field.clientHeight) return;
  const copy = document.createElement('div');
  const css = getComputedStyle(field);
  Object.assign(copy.style, {
    position: 'absolute',
    visibility: 'hidden',
    pointerEvents: 'none',
    left: '0',
    top: '0',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    font: css.font,
    lineHeight: css.lineHeight,
    letterSpacing: css.letterSpacing,
    padding: css.padding,
    width: field.clientWidth + 'px',
  });
  const at = field.selectionDirection === 'backward' ? field.selectionStart : field.selectionEnd;
  const anchor = document.createElement('span');
  anchor.textContent = field.value.slice(at) || '\u200b';
  copy.append(field.value.slice(0, at), anchor);
  field.parentElement!.append(copy);
  const y = anchor.offsetTop,
    line = parseFloat(css.lineHeight);
  copy.remove();
  if (y < field.scrollTop || y + line > field.scrollTop + field.clientHeight)
    field.scrollTop = Math.max(0, y - field.clientHeight * 0.45);
}

const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : undefined;

function boundary(value: string, index: number, right: boolean) {
  // Include the character at the caret when moving right and the one just
  // before it when moving left. A protected token is also one caret step.
  const at = right ? index : index - 1;
  if (at < 0 || at >= value.length) return index;
  const token = value.lastIndexOf('⟦', at);
  if (token !== -1) {
    const length = value.slice(token).match(/^⟦\d+⟧/u)?.[0].length;
    if (length && at < token + length) return right ? token + length : token;
  }
  const part = graphemes?.segment(value).containing(at);
  if (part) return right ? part.index + part.segment.length : part.index;
  if (right) return index + (value.codePointAt(index)! > 0xffff ? 2 : 1);
  return index - (index > 1 && value.codePointAt(index - 2)! > 0xffff ? 2 : 1);
}

type Start = { value: string; start: number; end: number; history: WritingHistory };

// Pass a new Start only when switching passages. Both writing modes keep one
// native textarea, even between successive additions with the keyboard open.
export function useWritingPad(
  start: Start,
  onInput: (area: HTMLTextAreaElement) => void,
  onSelect?: (area: HTMLTextAreaElement) => void,
  preview = false,
) {
  const { history } = start;
  const field = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const pendingReveal = useRef(false);
  const [inIME, setInIME] = useState(false);
  const [value, setValue] = useState(start.value);

  useLayoutEffect(() => {
    const area = field.current!;
    setValue(start.value);
    area.value = start.value;
    area.focus({ preventScroll: true });
    area.setSelectionRange(start.start, start.end);
    area.scrollTop = 0;
    reveal(area);
    const observer = new ResizeObserver(() => {
      // Resizing during composition must not disturb the IME selection.
      pendingReveal.current = composing.current;
      if (!composing.current) reveal(area);
    });
    observer.observe(area);
    return () => observer.disconnect();
  }, [start]);
  useLayoutEffect(() => {
    if (!preview) field.current!.focus({ preventScroll: true });
  }, [preview]);

  function update(area: HTMLTextAreaElement) {
    setValue(area.value);
    if (!composing.current) {
      history.record(area);
      onInput(area);
    }
  }
  function undo(redo: boolean) {
    if (composing.current || preview) return;
    const step = history.move(redo);
    if (!step) return;
    const area = field.current!;
    area.value = step.value;
    area.focus({ preventScroll: true });
    area.setSelectionRange(step.start, step.end);
    update(area);
    reveal(area);
  }

  // Intercept the OS undo command too. The browser's own stack can contain
  // text from a different paragraph since we deliberately keep focus.
  const beforeInput = useEffectEvent((e: InputEvent) => {
    if (composing.current || e.isComposing) return;
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      if (e.cancelable) {
        e.preventDefault();
        undo(e.inputType === 'historyRedo');
      }
    } else history.select(field.current!);
  });
  useLayoutEffect(() => {
    const area = field.current!;
    area.addEventListener('beforeinput', beforeInput);
    return () => area.removeEventListener('beforeinput', beforeInput);
  }, []);

  function insert(left: string, right = '') {
    const area = field.current!;
    if (composing.current) return;
    const { selectionStart: a, selectionEnd: b } = area;
    const inner = right ? value.slice(a, b) : '';
    const addition = left + inner + right;
    if (value.length - (b - a) + addition.length > area.maxLength) return;
    area.focus({ preventScroll: true });
    history.select(area);
    area.setRangeText(addition, a, b, 'end');
    area.setSelectionRange(a + left.length, a + left.length + inner.length);
    update(area);
    reveal(area);
  }
  function move(right: boolean) {
    if (composing.current) return;
    const area = field.current!;
    const { selectionStart: a, selectionEnd: b } = area;
    const at = a === b ? boundary(area.value, a, right) : right ? b : a;
    area.focus({ preventScroll: true });
    area.setSelectionRange(at, at);
    history.select(area);
    onSelect?.(area);
    reveal(area);
  }

  const props = {
    ref: field,
    value,
    onSelect: (e) => {
      if (composing.current) return;
      history.select(e.currentTarget);
      onSelect?.(e.currentTarget);
    },
    onCompositionStart: (e) => {
      composing.current = true;
      setInIME(true);
      history.select(e.currentTarget);
    },
    onCompositionEnd: (e) => {
      composing.current = false;
      setInIME(false);
      update(e.currentTarget);
      if (pendingReveal.current) {
        pendingReveal.current = false;
        reveal(e.currentTarget);
      }
    },
    onPaste: (e) => {
      if (composing.current) return;
      history.select(e.currentTarget);
      pasteIntoField(e);
    },
    onChange: (e) => update(e.currentTarget),
  } satisfies TextareaHTMLAttributes<HTMLTextAreaElement> & { ref: typeof field };
  return { value, field, composing, inIME, props, history, undo, move, insert };
}

type Pad = ReturnType<typeof useWritingPad>;

export function WritingPanel({
  name,
  pad,
  close,
  apply,
  children,
  size = 17,
  spacing = 1.85,
}: {
  name: string;
  pad: Pad;
  close: () => void;
  apply: () => void;
  children: ReactNode;
  size?: number;
  spacing?: number;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = panel.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(
    <dialog
      aria-label={name}
      ref={panel}
      className="writer-dialog"
      style={{ '--write-size': Math.max(16, size) + 'px', '--write-spacing': spacing } as CSSProperties}
      onCancel={(e) => {
        e.preventDefault();
        if (!pad.composing.current) close();
      }}
      onKeyDown={(e) => {
        if (pad.composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.metaKey || e.ctrlKey) {
          const key = e.key.toLowerCase();
          if (key === 'enter') {
            e.preventDefault();
            apply();
          }
          if (key === 'z' || key === 'y') {
            e.preventDefault();
            pad.undo(key === 'y' || e.shiftKey);
          }
        }
      }}
    >
      {children}
    </dialog>,
    document.body,
  );
}

export function HistoryButtons({ pad }: { pad: Pad }) {
  return (
    <div className="writer-history" onMouseDown={(e) => e.preventDefault()}>
      <button
        aria-label="撤销输入"
        disabled={pad.inIME || !pad.history.canUndo}
        onClick={() => pad.undo(false)}
      >
        <Undo2 />
      </button>
      <button
        aria-label="重做输入"
        disabled={pad.inIME || !pad.history.canRedo}
        onClick={() => pad.undo(true)}
      >
        <Redo2 />
      </button>
    </div>
  );
}

export function WritingTools({ pad, target }: { pad: Pad; target?: Target }) {
  return (
    <div className="writer-symbols" onMouseDown={(e) => e.preventDefault()}>
      <button
        className="writer-arrow"
        disabled={pad.inIME}
        aria-label="光标左移"
        onClick={() => pad.move(false)}
      >
        <ChevronLeft />
      </button>
      <button
        className="writer-arrow"
        disabled={pad.inIME}
        aria-label="光标右移"
        onClick={() => pad.move(true)}
      >
        <ChevronRight />
      </button>
      {target?.guards.map((g, i) => {
        const token = '⟦' + (i + 1) + '⟧';
        const present = pad.value.includes(token);
        return (
          <button
            key={token}
            disabled={present || pad.inIME}
            aria-label={'补回标记 ' + token}
            className="writer-token"
            onClick={() => pad.insert(token)}
          >
            <LockKeyhole />
            {token}
            <span>{g.label}</span>
            {!present && '补回'}
          </button>
        );
      })}
      {[
        '，',
        '。',
        '；',
        '：',
        '、',
        '（）',
        '“”',
        '《》',
        '—',
        ...(target?.block.latex ? [] : ['%']),
      ].map((s) => (
        <button
          key={s}
          disabled={pad.inIME}
          aria-label={'插入' + s}
          onClick={() => pad.insert(s[0], s[1])}
        >
          {s}
        </button>
      ))}
    </div>
  );
}
