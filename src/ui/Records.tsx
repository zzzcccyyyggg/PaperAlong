import { useState, useSyncExternalStore } from 'react';
import { History, LocateFixed, RotateCcw, MessagesSquare } from 'lucide-react';
import { displayText, targetFor, type Block, type Manuscript, type Target } from '../document/model';
import { Discussions, type Discussion } from '../workspace/discussions';
import { Comparison } from './shared';
import { NumberCheck } from './NumberCheck';

type Props = {
  discussions: Discussions;
  book: Manuscript;
  locate: (target: Target, openChat?: boolean) => void;
  resume: (clearSelection?: boolean) => void;
  restore: (block: Block) => void;
};

function ConversationCard({
  item,
  resume: openAssistant,
  book,
  locate,
  discussions,
}: Omit<Props, 'restore'> & { item: Discussion }) {
  const t = item.target;
  const { history, proposal, busy, input, isExample } = item.data;
  function resume() {
    discussions.select(item.room);
    if (t) locate(t, true);
    else openAssistant(true);
  }
  if (!t)
    return (
      <section className="record-card">
        <div className="record-meta">
          <span>自由讨论</span>
          <span>{history.length} 轮</span>
        </div>
        <p className="record-summary">{input || history.at(-1)?.question}</p>
        <button className="text-action" onClick={resume}>
          <MessagesSquare />
          继续讨论
        </button>
      </section>
    );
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
          : '选文';
  return (
    <section className="record-card">
      <div className="record-meta">
        <span className={!stale && item.pending ? 'record-open' : ''}>{state}</span>
        <span>{history.length ? history.length + ' 轮' : ''}</span>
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
          <button className="text-action" onClick={resume}>
            <MessagesSquare />
            继续讨论
          </button>
        </>
      )}
    </section>
  );
}

export function Records({ discussions, book, locate, restore, resume }: Props) {
  useSyncExternalStore(discussions.subscribe, discussions.revision);
  const records = discussions.records;
  const groups = Map.groupBy(records, (record) => record.room);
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
          对话 {groups.size}
        </button>
        <button aria-pressed={!chat} onClick={() => setWhich('changes')}>
          已改段落 {changes.length}
        </button>
      </div>
      {chat ? (
        records.length ? (
          [...groups].map(([room, entries]) => (
            <section key={room.id} className="room-records">
              <button
                className="room-heading"
                onClick={() => {
                  discussions.select(room);
                  resume();
                }}
              >
                <MessagesSquare />
                <strong>{room.name}</strong>
                <small>{discussions.current === room ? '当前对话' : '切换对话'}</small>
              </button>
              {entries.map((t) => (
                <ConversationCard
                  key={t.id}
                  item={t}
                  resume={resume}
                  book={book}
                  locate={locate}
                  discussions={discussions}
                />
              ))}
            </section>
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
