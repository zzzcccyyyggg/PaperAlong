import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import {
  Undo2,
  Redo2,
  ArrowLeft,
  ArrowDown,
  ArrowUp,
  Check,
  Columns2,
  LockKeyhole,
  PencilLine,
  Sparkles,
} from 'lucide-react';
import {
  checkCandidate,
  displayText,
  MAX_SELECTION,
  targetFor,
  type Block,
  type Target,
} from '../document/model';
import type { WritingDraft, WritingDrafts } from '../workspace/drafts';
import { Comparison } from './shared';
import { NumberCheck } from './NumberCheck';
import { WritingHistory } from './writingHistory';
import './writer.css';

type Props = {
  target: Target;
  blocks: Block[];
  drafts: WritingDrafts;
  size: number;
  spacing: number;
  keep: (draft: WritingDraft) => void;
  cloudState?: string;
  close: (ask: boolean) => void;
  move: (to: Target) => void;
  commit: (text: string, next?: Target) => void;
};

function initial(target: Target, drafts: WritingDrafts) {
  const end = target.original.length;
  return drafts.find(target) ?? { target, value: target.original, start: end, end };
}

// Measure only on a viewport change or explicit caret restore. Reflowing
// the textarea on every composition update breaks mobile selection handles.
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
  const at = field.selectionEnd;
  const anchor = document.createElement('span');
  anchor.textContent = field.value.slice(at, at + 1) || '\u200b';
  copy.append(field.value.slice(0, at), anchor, field.value.slice(at + 1));
  field.parentElement!.append(copy);
  const y = anchor.offsetTop,
    line = parseFloat(css.lineHeight);
  copy.remove();
  if (y < field.scrollTop || y + line > field.scrollTop + field.clientHeight)
    field.scrollTop = Math.max(0, y - field.clientHeight * 0.45);
}

export function Writer({
  target,
  blocks,
  drafts,
  size,
  spacing,
  keep,
  close,
  move,
  commit,
  cloudState,
}: Props) {
  const panel = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const [preview, setPreview] = useState(false);
  const [value, setValue] = useState(() => initial(target, drafts).value);
  const [history, setHistory] = useState(() => new WritingHistory(initial(target, drafts)));
  const histories = useRef(new Map<Block, WritingHistory>());
  const [inIME, setInIME] = useState(false);
  const [problem, setProblem] = useState('');
  const positions = useRef(new Map<Block, WritingDraft>());
  const { block } = target;
  const index = blocks.indexOf(block);
  const cell = block.cell;
  const partial = target.start > 0 || target.end < block.text.length;
  const changed = value !== target.original;
  const error = checkCandidate(target, value);
  const valid = changed && !error;
  const label = cell
    ? '表格 · 第 ' + (cell.row + 1) + ' 行 ' + (cell.col + 1) + ' 列'
    : partial
      ? '编辑选句'
      : block.kind === 'prose'
        ? '编辑段落'
        : '编辑文字';
  let heading: Block | undefined;
  for (let i = index; i >= 0; i--) {
    if (blocks[i].kind === 'heading' || blocks[i].kind === 'subheading') {
      heading = blocks[i];
      break;
    }
  }
  const title = heading ? displayText(targetFor(heading)) : '专注写作';

  function neighbor(step: number) {
    for (let i = index + step; i >= 0 && i < blocks.length; i += step) {
      const b = blocks[i];
      if (cell && b.cell?.table !== cell.table) break;
      if (!cell && (b.cell || b.kind !== 'prose')) continue;
      if (b.readonly || !b.text.trim()) continue;
      const t = positions.current.get(b)?.target ?? targetFor(b);
      if (t.original.length <= MAX_SELECTION * 2) return t;
    }
  }
  const previous = neighbor(-1),
    next = neighbor(1);

  useLayoutEffect(() => {
    const dialog = panel.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useLayoutEffect(() => {
    const at = positions.current.get(target.block) ?? initial(target, drafts);
    const area = field.current!;
    setProblem('');
    setValue(at.value);
    setPreview(false);
    setHistory(histories.current.get(target.block) ?? new WritingHistory(at));
    // Keep the same native input across paragraphs so the keyboard stays open.
    area.value = at.value;
    area.focus({ preventScroll: true });
    area.setSelectionRange(at.start, at.end);
    area.scrollTop = 0;
    reveal(area);
    const observer = new ResizeObserver(() => reveal(area));
    observer.observe(area);
    return () => observer.disconnect();
  }, [target, drafts]);

  function sync() {
    const area = field.current;
    if (cloudState && area && !composing.current && area.value.length <= MAX_SELECTION * 2)
      keep({ target, value: area.value, start: area.selectionStart, end: area.selectionEnd });
  }
  function remember() {
    const area = field.current!;
    histories.current.delete(block);
    histories.current.set(block, history);
    if (histories.current.size > 8) histories.current.delete(histories.current.keys().next().value!);
    const draft = { target, value: area.value, start: area.selectionStart, end: area.selectionEnd };
    positions.current.set(block, draft);
    keep(draft);
  }
  function leave(ask = false) {
    if (composing.current) return;
    remember();
    close(ask);
  }
  function jump(t?: Target) {
    if (!t || composing.current) return;
    remember();
    setPreview(false);
    move(t);
  }
  function apply(to?: Target) {
    if (composing.current || !valid) return;
    try {
      positions.current.delete(block);
      setPreview(false);
      commit(value, to);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : '请检查本段文字。');
    }
  }
  function undoInput(redo: boolean) {
    if (composing.current || preview) return;
    const step = history.move(redo);
    if (!step) return;
    const area = field.current!;
    area.value = step.value;
    area.focus({ preventScroll: true });
    area.setSelectionRange(step.start, step.end);
    setValue(step.value);
    sync();
    setProblem('');
    reveal(area);
  }
  useLayoutEffect(() => {
    const area = field.current!;
    function onInput(e: InputEvent) {
      if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
        if (e.cancelable) {
          e.preventDefault();
          undoInput(e.inputType === 'historyRedo');
        }
      } else if (!composing.current) history.select(area);
    }
    area.addEventListener('beforeinput', onInput);
    return () => area.removeEventListener('beforeinput', onInput);
  }, [history, preview]);
  function insert(left: string, right = '') {
    const area = field.current!;
    if (composing.current) return;
    const { selectionStart: a, selectionEnd: b } = area;
    const inner = right ? value.slice(a, b) : '';
    const text = value.slice(0, a) + left + inner + right + value.slice(b);
    if (text.length > MAX_SELECTION * 2) return;
    area.focus({ preventScroll: true });
    history.select(area);
    area.setRangeText(left + inner + right, a, b, 'end');
    area.setSelectionRange(a + left.length, a + left.length + inner.length);
    history.record(area);
    setValue(text);
    sync();
    reveal(area);
  }
  function compare() {
    if (composing.current) return;
    if (!preview) field.current?.blur();
    setPreview(!preview);
  }
  useLayoutEffect(() => {
    if (!preview) field.current?.focus({ preventScroll: true });
  }, [preview]);

  return createPortal(
    <dialog
      aria-label="专注写作"
      ref={panel}
      className="writer-dialog"
      style={{ '--write-size': Math.max(16, size) + 'px', '--write-spacing': spacing } as CSSProperties}
      onCancel={(e) => {
        e.preventDefault();
        leave();
      }}
      onKeyDown={(e) => {
        if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.metaKey || e.ctrlKey) {
          const key = e.key.toLowerCase();
          if (key === 'enter') {
            e.preventDefault();
            apply();
          }
          if (key === 'z' || key === 'y') {
            e.preventDefault();
            undoInput(key === 'y' || e.shiftKey);
          }
        }
      }}
    >
      <header className="writer-head">
        <button onClick={() => leave()}>
          <ArrowLeft />
          收起
        </button>
        <strong>{title}</strong>
        <button aria-pressed={preview} onClick={compare}>
          {preview ? (
            <>
              <PencilLine />
              继续写
            </>
          ) : (
            <>
              <Columns2 />
              对照
            </>
          )}
        </button>
      </header>
      <div className="writer-meta">
        <span>{label}</span>
        {!preview && (
          <div className="writer-history" onMouseDown={(e) => e.preventDefault()}>
            <button
              aria-label="撤销输入"
              disabled={inIME || !history.canUndo}
              onClick={() => undoInput(false)}
            >
              <Undo2 />
            </button>
            <button
              aria-label="重做输入"
              disabled={inIME || !history.canRedo}
              onClick={() => undoInput(true)}
            >
              <Redo2 />
            </button>
          </div>
        )}
        <span className="writer-count">{Array.from(displayText(target, value)).length} 字</span>
        {changed && (
          <span className="writer-state">
            {drafts.find(target)?.value === value ? '已暂存' : '未应用'}
          </span>
        )}
      </div>
      {preview && (
        <div className="writer-proof">
          <strong>原文</strong>
          <p>{displayText(target)}</p>
          <strong>修改对照</strong>
          <Comparison before={displayText(target)} after={displayText(target, value)} />
          <NumberCheck before={target.original} after={value} />
        </div>
      )}
      <div className="writer-field" hidden={preview}>
        {partial && (
          <p className="writer-surround">
            {target.start > 0 && displayText(targetFor(block, 0, target.start)).slice(-65)}
            <b>〔选句〕</b>
            {target.end < block.text.length && displayText(targetFor(block, target.end)).slice(0, 65)}
          </p>
        )}
        <textarea
          aria-label="修改文字"
          ref={field}
          maxLength={MAX_SELECTION * 2}
          value={value}
          onSelect={(e) => {
            if (!composing.current) history.select(e.currentTarget);
            sync();
          }}
          onCompositionStart={(e) => {
            composing.current = true;
            setInIME(true);
            history.select(e.currentTarget);
          }}
          onCompositionEnd={(e) => {
            composing.current = false;
            setInIME(false);
            history.record(e.currentTarget);
            setValue(e.currentTarget.value);
            sync();
          }}
          onChange={(e) => {
            if (!composing.current) history.record(e.currentTarget);
            setValue(e.currentTarget.value);
            sync();
            setProblem('');
          }}
          placeholder="写下这一段…"
        />
      </div>
      {(error || problem) && (
        <div role="alert" className="writer-warning">
          {problem || error}
        </div>
      )}
      {!preview && (
        <div className="writer-symbols" onMouseDown={(e) => e.preventDefault()}>
          {target.guards.map((g, i) => {
            const token = '⟦' + (i + 1) + '⟧';
            const present = value.includes(token);
            return (
              <button
                key={token}
                disabled={present}
                aria-label={'补回标记 ' + token}
                className="writer-token"
                onClick={() => insert(token)}
              >
                <LockKeyhole />
                {token}
                <span>{g.label}</span>
                {!present && '补回'}
              </button>
            );
          })}
          {['，', '。', '；', '：', '、', '（）', '“”', '《》', '—', ...(block.latex ? [] : ['%'])].map(
            (s) => (
              <button key={s} aria-label={'插入' + s} onClick={() => insert(s[0], s[1])}>
                {s}
              </button>
            ),
          )}
        </div>
      )}
      <nav onMouseDown={(e) => e.preventDefault()} className="writer-steps" aria-label="切换编辑位置">
        <button disabled={!previous} onClick={() => jump(previous)}>
          <ArrowUp />
          {cell ? '上一格' : '上一段'}
        </button>
        <small>{cloudState || '切换或收起会暂存'}</small>
        <button disabled={!next} onClick={() => jump(next)}>
          {cell ? '下一格' : '下一段'}
          <ArrowDown />
        </button>
      </nav>
      <footer className="writer-actions">
        <button disabled={!!error || target.original.length > MAX_SELECTION} onClick={() => leave(true)}>
          <Sparkles />
          交给 AI
        </button>
        {next && (
          <button
            className="outline-btn"
            disabled={!valid}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => apply(next)}
          >
            应用并继续
          </button>
        )}
        <button className="main-btn" disabled={!valid} onClick={() => apply()}>
          <Check />
          应用修改
        </button>
      </footer>
    </dialog>,
    document.body,
  );
}
