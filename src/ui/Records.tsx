import { currentPassage } from '../document/passage.ts';
import { useState, useSyncExternalStore } from 'react';
import { History, LocateFixed, RotateCcw, MessagesSquare, Trash2, PencilLine } from 'lucide-react';
import { displayText, targetFor, type Block, type Manuscript, type Target } from '../document/model';
import { Discussions, type Discussion } from '../workspace/discussions';
import { Comparison } from './shared';
import { NumberCheck } from './NumberCheck';

import type { WritingDraft } from '../workspace/drafts';
type WritingProps = {
  drafts: readonly WritingDraft[];
  showDrafts: boolean;
  onWrite: (target: Target) => void;
  onDelete: (target: Target) => void;
};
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
  const stale = t.passage ? !currentPassage(book.blocks, t.passage) : current !== t.block;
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

export function Records({
  discussions,
  book,
  locate,
  restore,
  resume,
  drafts,
  showDrafts,
  onWrite,
  onDelete,
}: Props & WritingProps) {
  useSyncExternalStore(discussions.subscribe, discussions.revision);
  const records = discussions.records;
  const groups = Map.groupBy(records, (record) => record.room);
  const changes = book.blocks.flatMap((after) => {
    const before = book.original(after);
    const cell = after.cell;
    if (cell && cell.table < 0 && (cell.row || cell.col)) return [];
    return before?.text === after.text && !after.format ? [] : [{ after, before }];
  });
  const ids = new Set(book.blocks.map((b) => b.id));
  const removed = book.file.blocks.filter((b) => !ids.has(b.id));
  const total = changes.length + removed.length;
  const [which, setWhich] = useState<'chat' | 'changes' | 'writing'>(() =>
    showDrafts ? 'writing' : records.some((t) => t.pending) || !total ? 'chat' : 'changes',
  );
  const chat = which === 'chat';
  const writing = which === 'writing';
  return (
    <section className="records">
      <div className="switch">
        <button aria-pressed={chat} onClick={() => setWhich('chat')}>
          对话 {groups.size}
        </button>
        {(drafts.length > 0 || writing) && (
          <button aria-pressed={writing} onClick={() => setWhich('writing')}>
            草稿 {drafts.length}
          </button>
        )}
        <button aria-pressed={which === 'changes'} onClick={() => setWhich('changes')}>
          修改记录 {total}
        </button>
      </div>
      {writing ? (
        <>
          <p className="hint">
            {drafts.length
              ? '草稿尚未写入正文。保存私人工作稿，可在其他设备续写。'
              : '没有暂存的写作草稿。'}
          </p>
          {drafts.map(({ target: t, value }, i) => {
            const live = t.passage
              ? currentPassage(book.blocks, t.passage)
              : book.get(t.block.id) === t.block;
            return (
              <section className="record-card" key={i}>
                <div className="record-meta">
                  <span>{live ? '待续写' : '原句已变 · 仅供回看'}</span>
                  <button
                    aria-label="删除写作草稿"
                    onClick={() => {
                      if (confirm('删除这份草稿？正文会保留。')) onDelete(t);
                    }}
                  >
                    <Trash2 />
                  </button>
                </div>
                <button
                  className="record-quote"
                  title="定位正文"
                  onClick={() => locate(live ? t : targetFor(book.get(t.block.id)))}
                >
                  {displayText(t)}
                </button>
                <p className="writing-sample">{value ? displayText(t, value) : '（空草稿）'}</p>
                {live && (
                  <button className="text-action" onClick={() => onWrite(t)}>
                    <PencilLine />
                    继续写作
                  </button>
                )}
              </section>
            );
          })}
        </>
      ) : chat ? (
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
      ) : total ? (
        <>
          <p className="hint">
            {removed.length
              ? '撤销可以一起恢复本次合并或删除的内容。还原会恢复对应的文字和格式。'
              : '与打开时的原稿比较。可以逐处查看和还原。'}
          </p>
          {removed.map((block) => (
            <section className="record-card" key={block.id}>
              <div className="record-meta">原文已合并或删除</div>
              <p className="record-summary">{displayText(targetFor(block))}</p>
            </section>
          ))}
          {changes.map(({ before, after }, i) => (
            <section className="record-card" key={after.id}>
              <div className="record-meta">
                <button onClick={() => locate(targetFor(after))}>
                  <LocateFixed />
                  定位第 {i + 1} 处
                </button>
                <button onClick={() => restore(after)}>
                  <RotateCcw />
                  {before ? '还原' : after.cell ? '删除表格' : '移除新增内容'}
                </button>
              </div>
              {!before && after.cell ? (
                <p className="record-summary">新建表格</p>
              ) : (
                <>
                  {after.format && (
                    <p className="record-summary">
                      已修改
                      {after.format.tableBorder || after.format.tableWidth
                        ? '表格'
                        : after.format.cellFill
                          ? '单元格'
                          : '文字'}
                      格式
                    </p>
                  )}
                  {before?.text === after.text ? (
                    <p className="record-summary">{displayText(targetFor(after))}</p>
                  ) : (
                    <Comparison
                      before={before ? displayText(targetFor(before)) : ''}
                      after={displayText(targetFor(after))}
                    />
                  )}
                </>
              )}
              {before && (
                <NumberCheck before={targetFor(before).original} after={targetFor(after).original} />
              )}
            </section>
          ))}
        </>
      ) : (
        <div className="empty">
          <History />
          <strong>正文与原稿一致</strong>
          <p>应用修改后，可在这里对照和还原。</p>
        </div>
      )}
    </section>
  );
}
