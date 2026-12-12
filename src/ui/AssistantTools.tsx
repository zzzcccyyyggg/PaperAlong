import { useMemo, useState } from 'react';
import { ChevronRight, Search } from 'lucide-react';
import { displayText, sameTarget, type Target } from '../document/model';
import type { Context } from '../document/context';
import type { Discussion, Discussions } from '../workspace/discussions';
import { Dialog } from './shared';

type Timeline = ReturnType<Discussions['timeline']>;
type ConversationProps = { name: string; timeline: Timeline; close: () => void };

export function RequestPreview({
  name,
  timeline,
  close,
  draft,
  context,
  writing,
}: ConversationProps & { draft: Discussion; context?: Context; writing?: string }) {
  const { input, mode, proposal } = draft.data;
  const clips = draft.room.clips.length ? draft.room.clips : draft.autoClips();
  const history = timeline.slice(-4);
  const candidate = writing ?? proposal;
  return (
    <Dialog title="发送预览" close={close}>
      <div className="assistant-preview edit-body">
        <div className="preview-conversation">
          <b>{mode === 'revise' ? '改写' : '讨论'}</b>
          <span>{name}</span>
        </div>
        <p className="hint">以下材料将随本次提问发送。返回后可以继续调整。</p>
        <section>
          <strong>你的要求</strong>
          <p>{input.trim() || '尚未填写'}</p>
        </section>
        {draft.target && (
          <section>
            <strong>当前选文</strong>
            <p>{draft.target.original}</p>
          </section>
        )}
        {candidate && (
          <section>
            <strong>{writing !== undefined ? '写作草稿' : '当前建议'}</strong>
            <p>{candidate}</p>
          </section>
        )}
        {context && (
          <details open>
            <summary>前后文</summary>
            {context.before && <p>前 · {context.before}</p>}
            {context.after && <p>后 · {context.after}</p>}
          </details>
        )}
        {!!clips.length && (
          <details open>
            <summary>文献摘录 · {clips.length} 段</summary>
            {clips.map(({ source, part }, i) => (
              <section key={i}>
                <strong>
                  {source.title} · {part.location}
                </strong>
                <p>{part.text}</p>
              </section>
            ))}
          </details>
        )}
        {!!history.length && (
          <details>
            <summary>当前对话 · 最近 {history.length} 轮</summary>
            {history.map(({ turn }, i) => (
              <section key={turn.order ?? i}>
                <strong>{turn.question}</strong>
                <p>{turn.answer}</p>
              </section>
            ))}
          </details>
        )}
        <div className="dialog-actions">
          <button className="main-btn" onClick={close}>
            返回编辑
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function snippet(value: string, query: string) {
  const start = Math.max(0, value.toLowerCase().indexOf(query) - 22);
  return (start ? '…' : '') + value.slice(start, start + 110) + (start + 110 < value.length ? '…' : '');
}

export function ThreadFinder({
  name,
  timeline,
  target,
  close,
  jump,
}: ConversationProps & { target?: Target; jump: (index: number) => void }) {
  const [query, setQuery] = useState('');
  const [here, setHere] = useState(false);
  const [limit, setLimit] = useState(30);
  const find = query.toLowerCase().trim();
  const results = useMemo(() => {
    return timeline
      .flatMap(({ entry, turn }, index) => {
        const anchor = entry.target;
        if (here && !sameTarget(target, anchor)) return [];
        const reply = anchor ? displayText(anchor, turn.answer) : turn.answer;
        const contexts = [reply, ...(turn.sources ?? [])];
        if (anchor) contexts.push(displayText(anchor));
        const answer = contexts.find((s) => s.toLowerCase().includes(find));
        if (!answer && !turn.question.toLowerCase().includes(find)) return [];
        return [
          {
            index,
            question: snippet(turn.question, find),
            answer: snippet(answer || reply, find),
            mode: turn.mode,
          },
        ];
      })
      .reverse();
  }, [find, here, target, timeline]);
  return (
    <Dialog title="查找对话" close={close}>
      <div className="thread-finder">
        <div className="finder-search">
          <label>
            <Search />
            <input
              type="search"
              aria-label="搜索当前对话"
              autoFocus
              value={query}
              maxLength={160}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(30);
              }}
              placeholder="搜索提问、回答、选文或出处"
            />
          </label>
          <div>
            <span>{name}</span>
            <small>{results.length} 轮</small>
            {target && (
              <label>
                <input
                  type="checkbox"
                  checked={here}
                  onChange={(e) => {
                    setHere(e.target.checked);
                    setLimit(30);
                  }}
                />
                只看当前选文
              </label>
            )}
          </div>
        </div>
        <div className="finder-results">
          {results.slice(0, limit).map(({ index, question, answer, mode }) => (
            <button key={index} onClick={() => jump(index)}>
              <small>
                第 {index + 1} 轮 · {mode === 'discuss' ? '讨论' : '改写'}
              </small>
              <strong>{question}</strong>
              <span>{answer}</span>
              <ChevronRight />
            </button>
          ))}
          {!results.length && <p className="hint">此对话中没有匹配的消息。</p>}
          {results.length > limit && (
            <button className="finder-more" onClick={() => setLimit(limit + 30)}>
              显示更多
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
