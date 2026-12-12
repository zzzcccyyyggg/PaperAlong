import { useLayoutEffect, useRef, useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUp,
  Check,
  Eye,
  MessagesSquare,
  PencilLine,
  Plus,
  Quote,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { checkCandidate, displayText, type Target } from '../document/model';
import type { Discussions } from '../workspace/discussions';
import { Comparison } from './shared';
import { RequestPreview } from './AssistantTools';
import { NumberCheck } from './NumberCheck';
import './selection.css';

const prompts = {
  ask: '',
  polish: '用更严谨的学术语言润色，保留数据和原意。',
  expand: '在原意基础上适当扩写，补足推理衔接。不要增加未经证实的事实、数据或结论。',
};
export type QuickAction = keyof typeof prompts;
type Locate = (node: HTMLElement, target: Target) => Range | undefined;

// The canvas has its own scroll container. Anchor to the selection, including
// wrapped lines and separate formatted runs, without disturbing native Copy.
function useAnchor<T extends HTMLDivElement | HTMLDialogElement>(
  target: Target,
  range: Locate,
  dialog = false,
) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    const article = document.querySelector<HTMLElement>('article.paper')!;
    const area = article.closest<HTMLElement>('.reading')!;
    function place() {
      if (matchMedia('(max-width:850px)').matches) {
        node.style.cssText = '';
        return;
      }
      const rect = range(article, target)?.getBoundingClientRect();
      if (!rect) return;
      const view = area.getBoundingClientRect();
      const left = view.left + 10,
        right = view.right - 10;
      const top = view.top + 7,
        bottom = view.bottom - 7;
      const { width, height } = node.getBoundingClientRect();
      const above = rect.top - height - 10;
      const below = rect.bottom + 10;
      const y = above >= top && (!dialog || below + height > bottom) ? above : below;
      node.style.left =
        Math.max(left, Math.min(right - width, rect.left + (rect.width - width) / 2)) + 'px';
      node.style.top = Math.max(top, Math.min(bottom - height, y)) + 'px';
      node.style.visibility = !dialog && (rect.bottom < top || rect.top > bottom) ? 'hidden' : 'visible';
    }
    const observer = new ResizeObserver(place);
    observer.observe(area);
    observer.observe(node);
    area.addEventListener('scroll', place);
    window.addEventListener('resize', place);
    place();
    return () => {
      observer.disconnect();
      area.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
    };
  }, [target, range, dialog]);
  return ref;
}

export function SelectionTools({
  target,
  range,
  onQuick,
  onCite,
  onEdit,
  close,
}: {
  target: Target;
  range: Locate;
  onQuick: (action: QuickAction) => void;
  onCite: () => void;
  onEdit: () => void;
  close: () => void;
}) {
  const ref = useAnchor<HTMLDivElement>(target, range);
  useLayoutEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [close]);
  return (
    <div
      className="selection-tools"
      ref={ref}
      role="group"
      aria-label="选文操作"
      onMouseDown={(e) => e.preventDefault()}
      onClick={close}
    >
      <button onClick={() => onQuick('ask')}>
        <Sparkles />问 AI
      </button>
      {!target.block.readonly && (
        <>
          <button onClick={() => onQuick('polish')}>润色</button>
          <button onClick={() => onQuick('expand')}>扩写</button>
          <i />
          {!target.passage && (
            <>
              <button onClick={onEdit} aria-label="编辑选句">
                <PencilLine />
                改字
              </button>
              <button onClick={onCite} aria-label="快速引用">
                <Quote />
                引用
              </button>
            </>
          )}
        </>
      )}
      <button aria-label="隐藏选文工具" onClick={close}>
        <X />
      </button>
    </div>
  );
}

type Props = {
  target: Target;
  range: Locate;
  discussions: Discussions;
  sample: boolean;
  model: string;
  initial: QuickAction;
  close: () => void;
  full: () => void;
  setup: () => void;
  apply: (text: string) => void;
  write: (text: string) => void;
};

export function QuickAssistant({
  target,
  range,
  discussions,
  sample,
  model,
  initial,
  close,
  full,
  setup,
  apply,
  write,
}: Props) {
  const ref = useAnchor<HTMLDialogElement>(target, range, true);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [preview, setPreview] = useState(false);
  const { current, rooms } = discussions;
  const draft = useMemo(() => discussions.open(target, sample), [target, discussions, current, sample]);
  const { input, mode, busy, history, problem, proposal, isExample } = draft.data;
  const answer = history.at(-1);
  const issue = proposal && checkCandidate(target, proposal);
  const prompt = target.block.readonly ? 'ask' : initial;
  function preset(action: QuickAction) {
    const typed = draft.data.input;
    if (
      typed &&
      !Object.values(prompts).includes(typed) &&
      action !== 'ask' &&
      !confirm('将已输入的问题替换为这条指令？')
    )
      return;
    draft.update({
      mode: action === 'ask' ? 'discuss' : 'revise',
      input: action === 'ask' && !Object.values(prompts).includes(typed) ? typed : prompts[action],
    });
    inputRef.current?.focus();
  }
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    if (!draft.data.busy && (!draft.data.input || Object.values(prompts).includes(draft.data.input)))
      preset(prompt);
    else if (!draft.data.busy) inputRef.current?.focus();
    return () => el.close();
  }, [draft, prompt]);
  function send() {
    if (!input.trim() || busy) return;
    if (!model) return setup();
    void draft.submit();
  }
  const quote = displayText(target);
  const attachments = current.clips.length
    ? '附 ' + current.clips.length + ' 段文献'
    : discussions.library.length && discussions.autoSearch
      ? '自动检索文献'
      : '';

  return createPortal(
    <dialog
      ref={ref}
      aria-label="选文助手"
      className="quick-ai"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="quick-body">
        <header>
          <Sparkles />
          <strong>选文助手</strong>
          <select
            aria-label="选文对话"
            value={current.id}
            onChange={(e) => discussions.select(rooms[e.target.selectedIndex])}
          >
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <button title="新建对话" aria-label="另开对话" onClick={() => discussions.create()}>
            <Plus />
          </button>
          <button title="转到侧栏" aria-label="查看完整对话" onClick={full}>
            <MessagesSquare />
          </button>
          <button aria-label="关闭选文助手" onClick={close}>
            <X />
          </button>
        </header>
        <div className="quick-text">
          <blockquote>{quote}</blockquote>
          {answer?.mode === 'discuss' && <p>{answer.answer}</p>}
          {!!proposal && (
            <section>
              <b>{isExample ? '示例建议' : '修改建议'}</b>
              <Comparison before={quote} after={displayText(target, proposal)} />
              {issue ? (
                <p className="error" role="alert">
                  {issue}
                </p>
              ) : (
                <NumberCheck before={target.original} after={proposal} />
              )}
              <div className="quick-actions">
                <button
                  disabled={busy}
                  onClick={() => draft.update({ proposal: '', problem: '', isExample: false })}
                >
                  保留原句
                </button>
                {!target.passage && (
                  <button
                    disabled={busy || !!issue || proposal === target.original}
                    onClick={() => write(proposal)}
                  >
                    先改一改
                  </button>
                )}
                <button
                  className="main-btn"
                  disabled={busy || !!issue || proposal === target.original}
                  onClick={() => apply(proposal)}
                >
                  <Check />
                  采纳
                </button>
              </div>
            </section>
          )}
          {busy && <p role="status">正在生成{mode === 'discuss' ? '回答' : '修改建议'}…</p>}
          {problem && (
            <p className="error" role="alert">
              {problem}
            </p>
          )}
        </div>
        <div className="quick-prompts">
          <button aria-pressed={mode === 'discuss'} disabled={busy} onClick={() => preset('ask')}>
            提问
          </button>
          {!target.block.readonly && (
            <>
              <button
                aria-pressed={input === prompts.polish && mode === 'revise'}
                disabled={busy}
                onClick={() => preset('polish')}
              >
                润色
              </button>
              <button
                aria-pressed={input === prompts.expand && mode === 'revise'}
                disabled={busy}
                onClick={() => preset('expand')}
              >
                扩写
              </button>
              <button
                aria-pressed={mode === 'revise' && input !== prompts.polish && input !== prompts.expand}
                disabled={busy}
                onClick={() => {
                  draft.update({
                    mode: 'revise',
                    input: Object.values(prompts).includes(input) ? '' : input,
                  });
                  inputRef.current?.focus();
                }}
              >
                自定义改写
              </button>
            </>
          )}
        </div>
        <div className="quick-form">
          <textarea
            ref={inputRef}
            rows={2}
            disabled={busy}
            aria-label="选文要求"
            maxLength={1500}
            value={input}
            placeholder={mode === 'discuss' ? '针对选文提问…' : '想怎么改这段文字？'}
            onChange={(e) => draft.update({ input: e.target.value })}
            onKeyDown={(e) => {
              if (
                e.key === 'Enter' &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229 &&
                !e.shiftKey &&
                !matchMedia('(pointer:coarse)').matches
              ) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div>
            <button onClick={setup} title="模型与隐私">
              {model || '配置模型'}
            </button>
            <span>
              {mode === 'discuss' ? '讨论' : '改写'} · {attachments || quote.length + ' 字'}
            </span>
            <button disabled={busy} title="检查将发送的材料" onClick={() => setPreview(true)}>
              <Eye />
              预览
            </button>
            {busy ? (
              <button className="main-btn" aria-label="停止选文生成" onClick={() => draft.stop()}>
                <Square />
              </button>
            ) : (
              <button className="main-btn" aria-label="发送选文" disabled={!input.trim()} onClick={send}>
                <ArrowUp />
              </button>
            )}
          </div>
        </div>
      </div>
      {preview && (
        <RequestPreview
          name={current.name}
          timeline={discussions.timeline()}
          draft={draft}
          close={() => setPreview(false)}
        />
      )}
    </dialog>,
    document.body,
  );
}
