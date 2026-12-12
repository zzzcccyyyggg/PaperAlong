import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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
  TextQuote,
  X,
} from 'lucide-react';
import { checkCandidate, displayText, MAX_SELECTION, type Block, type Target } from '../document/model';
import { combinePieces, suggestionPieces } from '../document/suggestions';
import { Comparison, Dialog } from './shared';

import { surrounding } from '../document/context';
import { NumberCheck } from './NumberCheck';
import { Discussions, type Mode } from '../workspace/discussions';
type Props = {
  target?: Target;
  sample: boolean;
  model?: string;
  discussions: Discussions;
  blocks: Block[];
  onApply: (s: string) => void;
  onSetup: () => void;
  onLocate: () => void;
  onClear: () => void;
};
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
          onKeyDown={(e) => {
            if (!e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              if (!error && value !== target.original) commit(value);
            }
          }}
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
  discussions,
  blocks,
  onApply,
  onSetup,
  onLocate,
  onClear,
}: Props) {
  useSyncExternalStore(discussions.subscribe, discussions.revision);
  const active = discussions.find(target);
  const draft = useMemo(
    () => active ?? discussions.open(target, sample),
    [active, discussions, target, sample],
  );
  const { history, proposal, isExample, input, mode, busy, problem } = draft.data;
  const setInput = (input: string) => draft.update({ input });
  const setMode = (mode: Mode) => draft.update({ mode });
  const [include, setInclude] = useState(false);
  const context = useMemo(
    () => (model && target ? surrounding(blocks, target) : undefined),
    [model, blocks, target],
  );
  const [editing, setEditing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const pieces = useMemo(
    () => (target && proposal ? suggestionPieces(target, proposal) : []),
    [target, proposal],
  );
  const choices = pieces.filter((p) => p.change !== undefined);
  const [skipped, setSkipped] = useState(new Set<number>());
  const chosen = combinePieces(pieces, skipped);
  const list = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = list.current;
    if (el && (history.length || busy || problem)) el.scrollTop = el.scrollHeight;
  }, [history, busy, problem, proposal]);

  function submit() {
    if (!target || !input.trim() || busy) return;
    if (!model) return onSetup();
    void draft.submit(fetch, include ? context : undefined);
    setInclude(false);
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
                      draft.update({ isExample: false, problem: '', proposal: answer });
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
            {notice ? (
              <p className="error">{notice}</p>
            ) : (
              <NumberCheck before={target.original} after={proposal} />
            )}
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
                  draft.update({ isExample: false, problem: '', proposal: '' });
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
        {target && !busy && !include && (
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
        {include && context && (
          <div className="context-preview">
            <div className="section-meta">
              <strong>仅本次附上前后文</strong>
              <button aria-label="移除前后文" onClick={() => setInclude(false)}>
                <X />
              </button>
            </div>
            <div className="context-text">
              {context.before && (
                <p>
                  <b>前</b>
                  {context.before}
                </p>
              )}
              {context.after && (
                <p>
                  <b>后</b>
                  {context.after}
                </p>
              )}
            </div>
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
            {context && !busy && (
              <button
                type="button"
                aria-label="附上前后文"
                aria-pressed={include}
                title="预览前后文，仅随下一次提问发送"
                onClick={() => setInclude(!include)}
              >
                <TextQuote />
                前后文
              </button>
            )}
            {busy ? (
              <button
                key="stop"
                type="button"
                className="send"
                aria-label="停止生成"
                onClick={() => draft.stop()}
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
          {model
            ? include
              ? '本轮将附带上方预览的前后文'
              : '发送选文、要求、候选与最近四轮对话'
            : '未连接模型 · 查看接入方式'}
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
            <NumberCheck before={target.original} after={chosen} />
            <div className="dialog-actions">
              <button onClick={() => setChoosing(false)}>取消</button>
              <button
                className="main-btn"
                disabled={!!checkCandidate(target, chosen)}
                onClick={() => {
                  draft.update({ isExample: false, proposal: chosen === target.original ? '' : chosen });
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
            draft.update({ isExample: false, proposal: value, problem: '' });
            setEditing(false);
          }}
        />
      )}
    </>
  );
}
