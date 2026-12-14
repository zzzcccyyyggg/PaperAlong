import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowDown, ArrowUp, Check, Columns2, PencilLine, Sparkles } from 'lucide-react';
import { useWritingPad, HistoryButtons, WritingPanel, WritingTools } from './WritingPad';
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
  const [preview, setPreview] = useState(false);
  const histories = useRef(new Map<Block, WritingHistory>());
  const [problem, setProblem] = useState('');
  const positions = useRef(new Map<Block, WritingDraft>());
  const { block } = target;
  const start = useMemo(() => {
    const at = positions.current.get(block) ?? initial(target, drafts);
    return { ...at, history: histories.current.get(block) ?? new WritingHistory(at) };
  }, [target, drafts]);
  function sync(area: HTMLTextAreaElement) {
    if (cloudState && area.value.length <= MAX_SELECTION * 2)
      keep({ target, value: area.value, start: area.selectionStart, end: area.selectionEnd });
  }
  const pad = useWritingPad(
    start,
    (area) => {
      setProblem('');
      sync(area);
    },
    sync,
    { preview, cell: !!block.cell },
  );
  const { field, composing, value, history } = pad;
  const index = blocks.indexOf(target.passage?.first ?? block);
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
        ? '编辑选文'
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
    for (
      let i = (target.passage && step > 0 ? blocks.indexOf(target.passage.last) : index) + step;
      i >= 0 && i < blocks.length;
      i += step
    ) {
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
    setProblem('');
    setPreview(false);
  }, [target]);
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
      setProblem(e instanceof Error ? e.message : '请检查选文。');
    }
  }
  function compare() {
    if (composing.current) return;
    if (!preview) field.current?.blur();
    setPreview(!preview);
  }

  return (
    <WritingPanel
      name="专注写作"
      pad={pad}
      close={() => leave()}
      apply={() => apply()}
      size={size}
      spacing={spacing}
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
        {!preview && <HistoryButtons pad={pad} />}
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
          {...pad.props}
          maxLength={MAX_SELECTION * 2}
          placeholder="在这里修改…"
        />
      </div>
      {(error || problem) && (
        <div role="alert" className="writer-warning">
          {problem || error}
        </div>
      )}
      {!preview && <WritingTools pad={pad} target={target} />}
      <nav onMouseDown={(e) => e.preventDefault()} className="writer-steps" aria-label="切换编辑位置">
        <button disabled={!previous} onClick={() => jump(previous)}>
          <ArrowUp />
          {cell ? '上一格' : '上一处'}
        </button>
        <small>{cloudState || '切换或收起会暂存'}</small>
        <button disabled={!next} onClick={() => jump(next)}>
          {cell ? '下一格' : '下一处'}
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
    </WritingPanel>
  );
}
