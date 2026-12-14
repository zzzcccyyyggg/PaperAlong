import { currentPassage } from '../document/passage.ts';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  BookMarked,
  CornerDownLeft,
  LocateFixed,
  LockKeyhole,
  MessageCircle,
  PencilLine,
  Sparkles,
  Search,
  Eye,
  Square,
  TextQuote,
  X,
} from 'lucide-react';
import { checkCandidate, displayText, MAX_SELECTION, type Target } from '../document/model';
import { combinePieces, suggestionPieces } from '../document/suggestions';
import { Comparison, Dialog } from './shared';
import { RequestPreview, ThreadFinder } from './AssistantTools';
import './assistant.css';

import { surrounding } from '../document/context';
import { ConversationBar } from './ConversationBar';
import { Library } from './Library';
import { NumberCheck } from './NumberCheck';
import type { CitationTools } from './Citations';
import { SearchPreview } from './SearchPreview';
import { MAX_CLIPS } from '../workspace/references';
import type { WritingDraft } from '../workspace/drafts';
import { pasteIntoField } from './paste';
import { Discussions, type Mode } from '../workspace/discussions';
type Props = CitationTools & {
  sample: boolean;
  writing?: WritingDraft;
  handoff?: { draft: WritingDraft; room: number };
  onDetach: () => void;
  onWrite: (t: Target) => void;
  model?: string;
  discussions: Discussions;
  onApply: (s: string) => void;
  onDraft: (text: string) => void;
  onSetup: () => void;
  onLocate: () => void;
  onReturn: (t: Target) => void;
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
          onPaste={pasteIntoField}
          aria-label="修改文字"
          autoFocus
          rows={7}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229 &&
              (e.ctrlKey || e.metaKey) &&
              e.key === 'Enter'
            ) {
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

export function Assistant(props: Props) {
  const { discussions } = props;
  useSyncExternalStore(discussions.subscribe, discussions.revision);
  return <Conversation key={discussions.current.id} {...props} />;
}

function Conversation({
  target,
  sample,
  writing,
  handoff,
  onDetach,
  onWrite,
  model,
  discussions,
  blocks,
  onApply,
  onDraft,
  onCite,
  onBibliography,
  onSetup,
  onLocate,
  onReturn,
  onClear,
}: Props) {
  const attached =
    handoff && handoff.room === discussions.current.id && handoff.draft === writing
      ? writing
      : undefined;
  useEffect(() => {
    if (handoff && !attached) onDetach();
  }, [handoff, attached, onDetach]);
  const timeline = discussions.timeline();
  const { clips } = discussions.current;
  const [preview, setPreview] = useState(false);
  const [inspect, setInspect] = useState(false);
  const [search, setSearch] = useState(false);
  const [quick, setQuick] = useState('');
  const [library, setLibrary] = useState<'browse' | 'preview'>();
  const active = discussions.find(target);
  const draft = useMemo(
    () => active ?? discussions.open(target, sample),
    [active, discussions, target, sample],
  );
  const { proposal: priorProposal, isExample, input, mode, busy, problem } = draft.data;
  const proposal = attached ? '' : priorProposal;
  const setInput = (input: string) => {
    setQuick('');
    draft.update({ input });
  };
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
    if (el && (timeline.length || busy || problem || attached || proposal))
      el.scrollTop = el.scrollHeight;
  }, [timeline.length, busy, problem, proposal, attached]);

  function jump(index: number) {
    setSearch(false);
    const turn = list.current?.querySelectorAll<HTMLElement>('.turn')[index];
    if (!turn) return;
    const details = turn.querySelector('details');
    if (details) details.open = true;
    requestAnimationFrame(() => {
      turn.focus({ preventScroll: true });
      turn.scrollIntoView({ block: 'start', behavior: 'instant' });
    });
  }
  function preset(mode: Mode, input: string) {
    // Replacing a preset is safe only until the user types their own text.
    if (draft.data.input && draft.data.input !== quick) return;
    draft.update({ mode, input });
    setQuick(input);
    composer.current?.focus();
  }
  function submit() {
    if (!input.trim() || busy) return;
    if (!model) return onSetup();
    void draft.submit(fetch, include ? context : undefined, attached?.value);
    if (attached) onDetach();
    setInclude(false);
  }
  const notice = target && proposal ? checkCandidate(target, proposal) : '';
  return (
    <>
      <div className="assistant-nav">
        <ConversationBar discussions={discussions} openLibrary={() => setLibrary('browse')} />
        {!!timeline.length && (
          <button
            className="finder-toggle"
            title="查找对话"
            aria-label="查找对话"
            onClick={() => setSearch(true)}
          >
            <Search />
          </button>
        )}
      </div>
      {search && (
        <ThreadFinder
          name={discussions.current.name}
          timeline={timeline}
          target={target}
          close={() => setSearch(false)}
          jump={jump}
        />
      )}
      {inspect && (
        <RequestPreview
          name={discussions.current.name}
          timeline={timeline}
          draft={draft}
          context={include ? context : undefined}
          writing={attached?.value}
          close={() => setInspect(false)}
        />
      )}
      {library && (
        <Library
          discussions={discussions}
          blocks={blocks}
          target={target}
          onCite={onCite}
          onBibliography={onBibliography}
          preview={library === 'preview'}
          close={() => setLibrary(undefined)}
        />
      )}
      {preview && model && (
        <SearchPreview
          draft={draft}
          close={() => setPreview(false)}
          disable={() => {
            discussions.setAutoSearch(false);
            setPreview(false);
          }}
          manual={() => {
            setPreview(false);
            setLibrary('browse');
          }}
        />
      )}
      <div className="thread" ref={list}>
        {timeline.map(({ entry, turn: { question, answer, mode: m, sources, order } }, i) => {
          const anchor = entry.target;
          const stale =
            anchor &&
            (anchor.passage ? !currentPassage(blocks, anchor.passage) : !blocks.includes(anchor.block));
          const text = anchor ? displayText(anchor, answer) : answer;
          return (
            <div className="turn" tabIndex={-1} key={order ?? i}>
              {anchor && (
                <button
                  className="turn-quote"
                  title={stale ? '原句已变，仅供回看' : '选中这段正文'}
                  disabled={stale}
                  onClick={() => onReturn(anchor)}
                >
                  <LocateFixed />
                  <span>
                    {stale && '原句已变 · '}
                    {displayText(anchor)}
                  </span>
                </button>
              )}
              <p className="question">{question}</p>
              {sources?.map((s, n) => (
                <small className="turn-ref" key={n}>
                  <BookMarked />
                  {s}
                </small>
              ))}
              {m === 'discuss' ? (
                <p>{text}</p>
              ) : (
                <details>
                  <summary>第 {i + 1} 轮改写</summary>
                  <p>{text}</p>
                  {entry === draft && !stale && !attached && (
                    <button
                      disabled={busy}
                      onClick={() => {
                        draft.update({ isExample: false, problem: '', proposal: answer });
                      }}
                    >
                      使用这版
                    </button>
                  )}
                  {anchor && entry !== draft && !stale && (
                    <button onClick={() => onReturn(anchor)}>回到该选文</button>
                  )}
                </details>
              )}
            </div>
          );
        })}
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
          !timeline.length && (
            <div className="empty">
              <MessageCircle />
              <strong>从一个问题开始</strong>
              <p>直接提问或附上文献。划选文字，就能在这个对话里继续改稿。</p>
            </div>
          )
        )}
        {target && writing && (
          <section className="writing-review">
            <div className="section-meta">
              <strong>写作草稿</strong>
              <button onClick={() => onWrite(target)}>
                <PencilLine />
                返回写作
              </button>
            </div>
            {attached ? (
              <p>{displayText(target, writing.value)}</p>
            ) : (
              <small>草稿已暂存，回到写作页可交给 AI。</small>
            )}
          </section>
        )}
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
                disabled={!!notice || busy || proposal === target.original}
                title="带入专注写作，正文保持原样"
                onClick={() => {
                  if (isExample && !active) draft.update({});
                  onDraft(proposal);
                }}
              >
                带入写作
              </button>
              <button
                className="keep-source"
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
        {attached && (
          <div className="clip-bar writing-clip">
            <button onClick={() => onWrite(attached.target)}>
              <PencilLine />
              本轮附上写作草稿
            </button>
            <button onClick={onDetach} aria-label="移除本轮草稿">
              <X />
            </button>
          </div>
        )}
        {!!model && !!discussions.library.length && !clips.length && !busy && (
          <div className="auto-source">
            <label>
              <input
                type="checkbox"
                checked={discussions.autoSearch}
                onChange={(e) => discussions.setAutoSearch(e.target.checked)}
              />
              自动检索本稿文献
            </label>
            {discussions.autoSearch && (
              <button
                aria-label="预览自动检索"
                disabled={!input.trim()}
                onClick={() => setPreview(true)}
              >
                预览 · 至多 {MAX_CLIPS} 段
              </button>
            )}
          </div>
        )}
        {clips.length > 0 && (
          <div className="clip-bar">
            <button onClick={() => setLibrary('preview')} title="预览文献摘录">
              <BookMarked />
              <span>{clips[0].source.title}</span>本轮 {clips.length} 段
            </button>
            <button onClick={() => discussions.setClips([])} aria-label="移除本轮摘录">
              <X />
            </button>
          </div>
        )}
        {target && !busy && !include && !clips.length && !attached && (!input || input === quick) && (
          <div className="shortcuts">
            {!target.block.readonly && (
              <>
                <button onClick={() => preset('revise', '用更严谨的学术语言润色，保留数据和原意。')}>
                  学术润色
                </button>
                <button onClick={() => preset('revise', '精简表述，保留关键结论。')}>精简</button>
              </>
            )}
            <button onClick={() => preset('discuss', '这段话的逻辑和证据是否充分？')}>检查逻辑</button>
            <button
              onClick={() =>
                preset(
                  'discuss',
                  '请逐项核对这段话的证据。标明所用文献和位置，指出依据不足或缺少出处的表述。',
                )
              }
            >
              核对证据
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
            disabled={busy}
            aria-label="给 AI 的要求"
            placeholder={
              !target
                ? '讨论论文，或就参考文献提问…'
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
                e.keyCode !== 229 &&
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
                <option value="revise" disabled={!target || !!target.block.readonly}>
                  改写
                </option>
                <option value="discuss">讨论</option>
              </select>
              <ChevronDown />
            </label>
            {target && !target.block.readonly && !attached && (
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
                disabled={!input.trim()}
              >
                <ArrowUp />
              </button>
            )}
          </div>
        </form>
        <div className="composer-foot">
          <button className="api-hint" onClick={onSetup} title="模型与隐私">
            <span className={model ? 'dot online' : 'dot'} />
            <span>{model || '本地模式'}</span>
            {!model && '· 查看模型接入方式'}
            <ChevronDown />
          </button>
          {model && !busy && (
            <button
              className="inspect-request"
              aria-label="发送预览"
              title="查看将发送的内容"
              onClick={() => setInspect(true)}
            >
              <Eye />
              <span>
                {target ? '选文' : '提问'}
                {attached ? ' + 草稿' : proposal ? ' + 建议' : ''}
                {include ? ' + 前后文' : ''}
              </span>
              发送预览
            </button>
          )}
        </div>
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
