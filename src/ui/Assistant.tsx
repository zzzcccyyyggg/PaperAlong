import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  CircleHelp,
  CornerDownLeft,
  LocateFixed,
  LockKeyhole,
  MessageCircle,
  PencilLine,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { checkCandidate, displayText, MAX_SELECTION, type Target } from '../document/model';
import { combinePieces, suggestionPieces } from '../document/suggestions';
import { Comparison, Dialog } from './shared';

const example = '树冠覆盖率较高的街道上，行人报告的热舒适度更高。';
type Props = {
  target?: Target;
  sample: boolean;
  model?: string;
  pending: MutableRefObject<boolean>;
  onApply: (s: string) => void;
  onSetup: () => void;
  onLocate: () => void;
  onClear: () => void;
};
type Mode = 'revise' | 'discuss';
type Turn = { question: string; answer: string; mode: Mode };

export function GuardInfo({ target }: { target: Target }) {
  if (!target.guards.length) return null;
  return (
    <div className="guard-list">
      <LockKeyhole size={13} /> 受保护内容
      {target.guards.map((g, i) => (
        <span key={i} title={g.label}>
          ⟦{i + 1}⟧ {g.label.slice(0, 18)}
        </span>
      ))}
    </div>
  );
}

export function EditDialog({
  target,
  initial,
  title,
  action,
  commit,
  close,
}: {
  target: Target;
  initial: string;
  title: string;
  action: string;
  commit: (s: string) => void;
  close: () => void;
}) {
  const [value, setValue] = useState(initial);
  const error = checkCandidate(target, value);
  return (
    <Dialog title={title} close={close}>
      <div className="edit-body">
        <textarea
          aria-label="修改文字"
          autoFocus
          rows={7}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={MAX_SELECTION * 2}
        />
        <GuardInfo target={target} />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button onClick={close}>取消</button>
          <button
            className="main-btn"
            disabled={!!error || value === target.original}
            onClick={() => commit(value)}
          >
            {action}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

export function Assistant({
  target,
  sample,
  model,
  pending,
  onApply,
  onSetup,
  onLocate,
  onClear,
}: Props) {
  const [history, setHistory] = useState<Turn[]>([]);
  const [proposal, setProposal] = useState(sample ? example : '');
  const [isExample, setExample] = useState(sample);
  const [input, setInput] = useState('');
  const [editing, setEditing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const pieces = useMemo(
    () => (target && proposal ? suggestionPieces(target, proposal) : []),
    [target, proposal],
  );
  const choices = pieces.filter((p) => p.change !== undefined);
  const [skipped, setSkipped] = useState(new Set<number>());
  const chosen = combinePieces(pieces, skipped);
  const [mode, setMode] = useState<Mode>(target?.block.readonly ? 'discuss' : 'revise');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const controller = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    pending.current = Boolean(input || busy || editing || choosing || (proposal && !isExample));
    return () => {
      pending.current = false;
    };
  }, [pending, input, busy, editing, choosing, proposal, isExample]);
  useEffect(() => {
    const el = list.current;
    if (el && (history.length || busy || problem)) el.scrollTop = el.scrollHeight;
  }, [history, busy, problem, proposal]);

  async function submit() {
    if (!target || !input.trim() || busy) return;
    if (!model) {
      onSetup();
      return;
    }
    if (target.original.length > MAX_SELECTION) {
      setProblem('选文过长，请选择 6000 字以内的片段。');
      return;
    }
    const question = input.trim();
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setProblem('');
    try {
      const res = await fetch('/api/assist', {
        method: 'POST',
        signal: abort.signal,
        headers: { 'Content-Type': 'application/json', 'X-PaperAlong': '1' },
        body: JSON.stringify({
          mode,
          text: target.original,
          instruction: question,
          previous: proposal,
          history: history.slice(-4).map(({ question, answer }) => ({ question, answer })),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.answer) throw new Error(data.error || '未获得有效回答。');
      if (abort.signal.aborted) return;
      const answer: string = data.answer;
      setHistory((h) => [...h, { question, answer, mode }]);
      setInput('');
      if (mode === 'revise') {
        if (answer === target.original) {
          setProposal('');
          setExample(false);
          setProblem('模型建议保留原文，可以继续提出修改要求。');
        } else {
          setProposal(answer);
          setExample(false);
        }
      }
    } catch (e) {
      if (!abort.signal.aborted) setProblem(e instanceof Error ? e.message : '请求失败，请重试。');
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        setBusy(false);
      }
    }
  }
  const notice = target && proposal ? checkCandidate(target, proposal) : '';
  return (
    <>
      <div className="thread" ref={list}>
        {target ? (
          <section className="excerpt">
            <div className="section-meta">
              <button onClick={onLocate} title="回到原句">
                <LocateFixed />
                当前选文
              </button>
              <span>{displayText(target).length} 字</span>
              <button onClick={onClear} title="清除选文" aria-label="清除选文">
                <X />
              </button>
            </div>
            <p>{displayText(target)}</p>
            {target.block.readonly && <small>{target.block.readonly}</small>}
            <GuardInfo target={target} />
          </section>
        ) : (
          <div className="empty">
            <MessageCircle />
            <strong>从一句话开始</strong>
            <p>点选一个段落或划选原句，和 AI 讨论、修改，也可以自己动笔。</p>
          </div>
        )}
        {target &&
          history.map(({ question, answer, mode: m }, i) => (
            <div className="turn" key={i}>
              <p className="question">{question}</p>
              {m === 'discuss' ? (
                <p>{displayText(target, answer)}</p>
              ) : (
                <details>
                  <summary>第 {i + 1} 轮改写</summary>
                  <p>{displayText(target, answer)}</p>
                  <button
                    disabled={busy}
                    onClick={() => {
                      setExample(false);
                      setProblem('');
                      setProposal(answer);
                    }}
                  >
                    使用这版
                  </button>
                </details>
              )}
            </div>
          ))}
        {target && proposal && (
          <section className="suggestion">
            <div className="section-meta">
              <span className="suggest-icon">
                <Sparkles />
              </span>
              <strong>修改建议</strong>
              {isExample && <span className="example-label">示例</span>}
              {choices.length > 1 && (
                <button
                  className="choose"
                  disabled={busy}
                  onClick={() => {
                    setSkipped(new Set());
                    setChoosing(true);
                  }}
                >
                  逐处选择
                </button>
              )}
              <button
                title="微调建议"
                aria-label="微调建议"
                disabled={busy}
                onClick={() => setEditing(true)}
              >
                <PencilLine />
              </button>
            </div>
            <Comparison before={displayText(target)} after={displayText(target, proposal)} />
            {notice && <p className="error">{notice}</p>}
            <div className="review-actions">
              <button
                className="main-btn"
                disabled={!!notice || busy || proposal === target.original}
                onClick={() => onApply(proposal)}
              >
                <Check />
                应用修改
              </button>
              <button
                className="outline-btn"
                disabled={busy}
                onClick={() => {
                  setProposal('');
                  setProblem('');
                  setExample(false);
                }}
              >
                保留原文
              </button>
            </div>
          </section>
        )}
        {busy && (
          <p role="status" className="hint">
            正在{mode === 'revise' ? '推敲修改建议' : '整理回答'}…
          </p>
        )}
        {problem && (
          <p className="error" role="alert">
            {problem}
          </p>
        )}
      </div>
      <div className="composer">
        {target && !busy && (
          <div className="shortcuts">
            {!target.block.readonly && (
              <>
                <button
                  onClick={() => {
                    setMode('revise');
                    setInput('用更严谨的学术语言润色，保留数据和原意。');
                    composer.current?.focus();
                  }}
                >
                  学术润色
                </button>
                <button
                  onClick={() => {
                    setMode('revise');
                    setInput('精简表述，保留关键结论。');
                    composer.current?.focus();
                  }}
                >
                  精简
                </button>
              </>
            )}
            <button
              onClick={() => {
                setMode('discuss');
                setInput('这段话的逻辑和证据是否充分？');
                composer.current?.focus();
              }}
            >
              检查逻辑
            </button>
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <textarea
            ref={composer}
            rows={3}
            value={input}
            maxLength={1500}
            disabled={busy || !target}
            aria-label="给 AI 的要求"
            placeholder={
              !target
                ? '请先选中正文'
                : mode === 'revise'
                  ? proposal
                    ? '继续调整这段文字…'
                    : '告诉我你想怎么改…'
                  : '关于选文，你想讨论什么？'
            }
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                !matchMedia('(pointer: coarse)').matches
              ) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          <div className="form-bar">
            <label>
              <select
                aria-label="助手模式"
                value={mode}
                disabled={busy}
                onChange={(e) => setMode(e.target.value as Mode)}
              >
                <option value="revise" disabled={!!target?.block.readonly}>
                  改写
                </option>
                <option value="discuss">讨论</option>
              </select>
              <ChevronDown />
            </label>
            {target && !target.block.readonly && (
              <button type="button" disabled={busy} onClick={() => setEditing(true)}>
                <CornerDownLeft />
                手写建议
              </button>
            )}
            {busy ? (
              <button
                key="stop"
                type="button"
                className="send"
                aria-label="停止生成"
                onClick={() => controller.current?.abort()}
              >
                <Square />
              </button>
            ) : (
              <button
                key="send"
                type="submit"
                className="send"
                aria-label="发送"
                disabled={!input.trim() || !target}
              >
                <ArrowUp />
              </button>
            )}
          </div>
        </form>
        <button className="api-hint" onClick={onSetup}>
          <CircleHelp />
          {model ? '发送选文、要求与最近四轮对话' : '未连接模型 · 查看接入方式'}
        </button>
      </div>
      {choosing && target && (
        <Dialog title="选择要采纳的改动" close={() => setChoosing(false)}>
          <div className="edit-body">
            <p className="hint">取消勾选可保留该处原文。确认后仍可微调。</p>
            <div className="choices">
              {choices.map(({ change, before, after }) => (
                <label key={change}>
                  <input
                    type="checkbox"
                    checked={!skipped.has(change!)}
                    onChange={(e) => {
                      const next = new Set(skipped);
                      if (e.target.checked) next.delete(change!);
                      else next.add(change!);
                      setSkipped(next);
                    }}
                  />
                  <Comparison before={before} after={after} />
                </label>
              ))}
            </div>
            <b>预览</b>
            <p className="result">{displayText(target, chosen)}</p>
            <div className="dialog-actions">
              <button onClick={() => setChoosing(false)}>取消</button>
              <button
                className="main-btn"
                disabled={!!checkCandidate(target, chosen)}
                onClick={() => {
                  setProposal(chosen === target.original ? '' : chosen);
                  setExample(false);
                  setChoosing(false);
                }}
              >
                {chosen === target.original ? '保留原文' : '确认选择'}
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {editing && target && (
        <EditDialog
          title="编辑修改建议"
          action="预览差异"
          close={() => setEditing(false)}
          target={target}
          initial={proposal || target.original}
          commit={(value) => {
            setExample(false);
            setProposal(value);
            setEditing(false);
            setProblem('');
          }}
        />
      )}
    </>
  );
}
