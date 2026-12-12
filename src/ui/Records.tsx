import { useState, useSyncExternalStore } from 'react';
import { History, LocateFixed, RotateCcw, Trash2, MessagesSquare } from 'lucide-react';
import { displayText, targetFor, type Block, type Manuscript, type Target } from '../document/model';
import { Discussions, type Discussion } from '../workspace/discussions';
import { Comparison } from './shared';
import { NumberCheck } from './NumberCheck';

type Props = {
  discussions: Discussions;
  book: Manuscript;
  locate: (target: Target, openChat?: boolean) => void;
  restore: (block: Block) => void;
};

function ConversationCard({
  item,
  book,
  locate,
  discussions,
}: Omit<Props, 'restore'> & { item: Discussion }) {
  const t = item.target!;
  const { history, proposal, busy, input, isExample } = item.data;
  const current = book.get(t.block.id);
  const stale = current !== t.block;
  const state = stale
    ? '原句已变'
    : busy
      ? '生成中'
      : proposal && !isExample
        ? '待确认'
        : input
          ? '草稿'
          : history.length + ' 轮对话';
  return (
    <section className="record-card">
      <div className="record-meta">
        <span className={!stale && item.pending ? 'record-open' : ''}>{state}</span>
        <button
          title="删除对话"
          aria-label="删除对话"
          onClick={() => {
            if (confirm('删除这条对话及其中的建议和草稿？已应用的修改会保留。'))
              discussions.remove(item);
          }}
        >
          <Trash2 />
        </button>
      </div>
      <button
        className="record-quote"
        onClick={() => locate(stale ? targetFor(current) : t)}
        title="定位正文"
      >
        {displayText(t)}
      </button>
      {stale ? (
        <details>
          <summary>查看原对话</summary>
          <small>原句已变，以下内容仅供对照。</small>
          {history.map((turn, i) => (
            <div className="turn" key={i}>
              <p className="question">{turn.question}</p>
              <p>{displayText(t, turn.answer)}</p>
            </div>
          ))}
          {proposal && !isExample && (
            <Comparison before={displayText(t)} after={displayText(t, proposal)} />
          )}
          {input && <p>草稿 · {input}</p>}
        </details>
      ) : (
        <>
          <p className="record-summary">
            {input || history.at(-1)?.question || displayText(t, proposal)}
          </p>
          <button className="text-action" onClick={() => locate(t, true)}>
            <MessagesSquare />
            继续讨论
          </button>
        </>
      )}
    </section>
  );
}

export function Records({ discussions, book, locate, restore }: Props) {
  useSyncExternalStore(discussions.subscribe, discussions.revision);
  const records = discussions.records;
  const changes = book.blocks.flatMap((after, i) => {
    const before = book.file.blocks[i];
    return before.text === after.text ? [] : [{ after, before }];
  });
  const [which, setWhich] = useState<'chat' | 'changes'>(() =>
    records.some((t) => t.pending) || !changes.length ? 'chat' : 'changes',
  );
  const chat = which === 'chat';
  return (
    <section className="records">
      <div className="switch">
        <button aria-pressed={chat} onClick={() => setWhich('chat')}>
          对话 {records.length}
        </button>
        <button aria-pressed={!chat} onClick={() => setWhich('changes')}>
          已改段落 {changes.length}
        </button>
      </div>
      {chat ? (
        records.length ? (
          records.map((t) => (
            <ConversationCard
              key={t.id}
              item={t}
              book={book}
              locate={locate}
              discussions={discussions}
            />
          ))
        ) : (
          <div className="empty">
            <MessagesSquare />
            <strong>还没有对话</strong>
            <p>讨论过的选文、待确认建议和输入草稿都会留在这里。</p>
          </div>
        )
      ) : changes.length ? (
        <>
          <p className="hint">与打开时的原稿比较。还原某段不会影响其他段落。</p>
          {changes.map(({ before, after }, i) => (
            <section className="record-card" key={before.id}>
              <div className="record-meta">
                <button onClick={() => locate(targetFor(after))}>
                  <LocateFixed />
                  定位第 {i + 1} 处
                </button>
                <button onClick={() => restore(after)}>
                  <RotateCcw />
                  还原本段
                </button>
              </div>
              <Comparison
                before={displayText(targetFor(before))}
                after={displayText(targetFor(after))}
              />
              <NumberCheck before={targetFor(before).original} after={targetFor(after).original} />
            </section>
          ))}
        </>
      ) : (
        <div className="empty">
          <History />
          <strong>正文与原稿一致</strong>
          <p>应用修改后，可在这里逐段对照和还原。</p>
        </div>
      )}
    </section>
  );
}
