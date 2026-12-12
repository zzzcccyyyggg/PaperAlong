import { useRef, useState } from 'react';
import { ArrowRight, FilePenLine, MessageSquareText, NotebookPen, PencilLine } from 'lucide-react';
import { displayText } from '../document/model';
import type { ResumeItem } from '../workspace/resume';
import { Dialog } from './shared';
import './resume.css';

const filters = { all: '全部', draft: '草稿', proposal: '建议', note: '笔记' };
type Filter = keyof typeof filters;

function focusOnOpen(row: HTMLButtonElement | null) {
  // Set the native autofocus target before the shared dialog calls showModal().
  row?.setAttribute('autofocus', '');
}

function description(item: ResumeItem) {
  switch (item.kind) {
    case 'composition':
      return { label: '新段落', icon: FilePenLine, action: '续写', text: item.composition.value };
    case 'draft':
      return {
        label: '草稿',
        icon: PencilLine,
        action: '续写',
        text: displayText(item.target, item.draft.value.slice(0, 160)),
      };
    case 'proposal':
      return {
        label: '待确认',
        icon: MessageSquareText,
        action: '查看建议',
        text: displayText(item.target, item.entry.data.proposal.slice(0, 160)),
      };
    case 'note':
      return { label: '笔记', icon: NotebookPen, action: '定位原文', text: item.note.body };
  }
}

type Props = {
  items: readonly ResumeItem[];
  onPick: (item: ResumeItem) => void;
  close: () => void;
  initialFilter?: Filter;
};

export function Resume({ items, onPick, close, initialFilter }: Props) {
  const [filter, setFilter] = useState<Filter>(initialFilter ?? 'all');
  const list = useRef<HTMLDivElement>(null);
  const groups = {
    all: items,
    draft: [] as ResumeItem[],
    proposal: [] as ResumeItem[],
    note: [] as ResumeItem[],
  };
  for (const item of items) {
    groups[item.kind === 'composition' ? 'draft' : item.kind].push(item);
  }
  const visible = groups[filter];

  return (
    <Dialog title="继续写作" close={close}>
      <div
        className="resume-panel"
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
          const rows = list.current?.querySelectorAll('button');
          if (!rows?.length) return;
          e.preventDefault();
          const i = Array.from(rows).findIndex((row) => row === document.activeElement);
          const step = e.key === 'ArrowDown' ? 1 : -1;
          rows[
            i < 0 ? (step > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, i + step))
          ].focus();
        }}
      >
        <div role="group" aria-label="筛选写作记录" className="resume-filters">
          {(Object.keys(filters) as Filter[]).map((key) => (
            <button
              key={key}
              aria-pressed={filter === key}
              disabled={!groups[key].length && filter !== key}
              onClick={() => {
                setFilter(key);
                list.current?.scrollTo(0, 0);
              }}
            >
              {filters[key]} <span>{groups[key].length}</span>
            </button>
          ))}
        </div>
        <div ref={list} className="resume-list">
          {visible.map((item, i) => {
            const { label, icon: Icon, action, text } = description(item);
            const quote = displayText(item.target);
            return (
              <button
                className={'resume-item resume-' + item.kind}
                key={item.kind + '-' + i}
                ref={i === 0 ? focusOnOpen : undefined}
                onClick={() => onPick(item)}
              >
                <span className="resume-meta">
                  <Icon />
                  {label}
                  {item.kind === 'proposal' && <span>{item.entry.room.name}</span>}
                  {item.current && <small>当前选文</small>}
                  <b>
                    {action}
                    <ArrowRight />
                  </b>
                </span>
                <span className="resume-text">
                  {text.trim().slice(0, 160) || (item.kind === 'note' ? '（空笔记）' : '（空草稿）')}
                </span>
                <span className="resume-quote">
                  {item.kind === 'composition' ? '接在' : '原文'} ·{' '}
                  {item.kind === 'composition' ? quote.slice(-110) : quote.slice(0, 110)}
                </span>
              </button>
            );
          })}
          {!visible.length && (
            <p role="status">
              {items.length ? '该分类暂无内容。' : '写到一半的草稿、待确认的建议和笔记会显示在这里。'}
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
