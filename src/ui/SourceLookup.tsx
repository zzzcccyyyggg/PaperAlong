import { useMemo, useState } from 'react';
import { BookOpen, Check, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { displayText, type Target } from '../document/model';
import {
  citationParts,
  citationPreview,
  ordered,
  referenceDetails,
  referenceText,
} from '../workspace/citations';
import type { Reference } from '../workspace/references';
import { retrieve } from '../workspace/retrieval';
import { Passage } from './Library';
import { Dialog } from './shared';
import './source-lookup.css';

type Props = {
  library: Reference[];
  number?: number;
  passage?: string;
  target?: Target;
  onCite: (candidate: string) => void;
  onLibrary: () => void;
  close: () => void;
};
type Item = ReturnType<typeof ordered>[number];

function LookupSearch({
  value,
  setValue,
  excerpts = false,
}: {
  value: string;
  setValue: (text: string) => void;
  excerpts?: boolean;
}) {
  return (
    <div className="finder-search">
      <label>
        <Search />
        <input
          type="search"
          value={value}
          maxLength={160}
          aria-label={excerpts ? '查找文献片段' : '搜索引用条目'}
          placeholder={excerpts ? '查找关键词或位置' : '输入编号、题名、作者或 DOI'}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
    </div>
  );
}

function SourceCard({ entry, source, passage }: Item & { passage?: string }) {
  const [input, setInput] = useState('');
  const [position, setPosition] = useState<number>();
  const parts = useMemo(() => citationParts(source, entry.index), [source, entry]);
  const related = useMemo(() => {
    if (!passage || parts.length < 2) return;
    // Search only the cited paper. A matching passage is a reading aid,
    // never a claim that this source supports the sentence.
    return retrieve([{ ...source, parts }], '证据', passage)[0]?.part;
  }, [parts, passage, source]);
  const query = input.trim().toLowerCase();
  const results = useMemo(
    () =>
      query
        ? parts.filter(
            (part) =>
              part.text.toLowerCase().includes(query) || part.location.toLowerCase().includes(query),
          )
        : parts,
    [query, parts],
  );
  const at = position ?? (!query && related ? results.indexOf(related) : 0);
  const part = results[at];

  return (
    <>
      <div className="source-details">
        <strong>{entry.title}</strong>
        <p>{[entry.author, entry.publication, entry.year].filter(Boolean).join(' · ')}</p>
        {entry.doi && <p>DOI {entry.doi}</p>}
      </div>
      {source.manual ? (
        <p className="hint">这是手动录入的书目，未附文献原文。</p>
      ) : (
        <>
          <p className="hint">{source.title}</p>
          <LookupSearch
            excerpts
            value={input}
            setValue={(value) => {
              setInput(value);
              setPosition(undefined);
            }}
          />
          {part ? (
            <>
              <div className="source-position">
                <strong>{part.location}</strong>
                {results.length > 1 && (
                  <>
                    <button disabled={!at} onClick={() => setPosition(at - 1)} aria-label="上一片段">
                      <ChevronLeft />
                    </button>
                    <span aria-live="polite">
                      {at + 1} / {results.length}
                    </span>
                    <button
                      disabled={at + 1 === results.length}
                      onClick={() => setPosition(at + 1)}
                      aria-label="下一片段"
                    >
                      <ChevronRight />
                    </button>
                  </>
                )}
              </div>
              <Passage key={at} text={part.text} query={input.trim()} />
              {!query && part === related && (
                <p className="hint">按所在段落匹配，请核对原文能否支持这处表述。</p>
              )}
            </>
          ) : (
            <p className="hint">在这条文献中未找到匹配的片段。</p>
          )}
        </>
      )}
    </>
  );
}

function InsertionPreview({
  target,
  candidate,
  number,
}: {
  target: Target;
  candidate: string;
  number: number;
}) {
  const text = displayText(target, candidate);
  const marker = '[' + number + ']';
  const at = text.lastIndexOf(marker);
  const before = Array.from(text.slice(0, at));
  return (
    <p className="source-preview" aria-live="polite">
      {before.length > 60 && '…'}
      {before.slice(-60).join('')}
      <mark>{marker}</mark>
      {text.slice(at + marker.length)}
    </p>
  );
}

function QuickCite({
  items,
  target,
  onCite,
  close,
  onLibrary,
}: Omit<Props, 'library'> & { items: Item[] }) {
  const [input, setInput] = useState('');
  const [choice, setChoice] = useState<number>();
  const [limit, setLimit] = useState(25);
  const query = input.trim().toLowerCase();
  const matches = query
    ? items.filter(({ source, entry }) =>
        (referenceText(entry) + ' ' + source.title).toLowerCase().includes(query),
      )
    : items;
  const selected = matches.find(({ entry }) => entry.number === choice) ?? matches[0];
  const number = selected?.entry.number;
  const { candidate, reason } = number ? citationPreview(target, number) : {};

  return (
    <>
      {!!items.length && (
        <LookupSearch
          value={input}
          setValue={(value) => {
            setInput(value);
            setChoice(undefined);
            setLimit(25);
          }}
        />
      )}
      <div className="quick-citations" key={query}>
        {matches.slice(0, limit).map(({ entry }) => (
          <button
            key={entry.number}
            aria-pressed={number === entry.number}
            onClick={() => setChoice(entry.number)}
          >
            <b>[{entry.number}]</b>
            <span>{referenceDetails(entry)}</span>
            {entry.number === number && <Check />}
          </button>
        ))}
        {matches.length > limit && <button onClick={() => setLimit(limit + 25)}>显示更多</button>}
        {!matches.length && (
          <p className="hint">
            {items.length
              ? '没有匹配的引用条目。'
              : '本稿还没有引用条目。请打开文献库，点摘录旁的「引用」保存条目，或在「引用管理」中手动录入。'}
          </p>
        )}
      </div>
      {reason ? (
        <p className="hint" role="status">
          {reason}
        </p>
      ) : (
        target && candidate && <InsertionPreview target={target} candidate={candidate} number={number} />
      )}
      <div className="dialog-actions">
        <button onClick={onLibrary}>
          <BookOpen />
          打开文献库
        </button>
        {number && (
          <button
            className="main-btn"
            disabled={!!reason || !candidate}
            onClick={() => {
              if (!candidate || reason) return;
              onCite(candidate);
              close();
            }}
          >
            插入 [{number}]
          </button>
        )}
      </div>
    </>
  );
}

export function SourceLookup({ library, number, passage, ...actions }: Props) {
  const items = ordered(library);
  const item = items.find(({ entry }) => entry.number === number);
  return (
    <Dialog title={number ? '查看引用 [' + number + ']' : '快速引用'} close={actions.close}>
      <div className="source-lookup edit-body">
        {number ? (
          <>
            {item ? (
              <SourceCard key={number} {...item} passage={passage} />
            ) : (
              <p>本稿中找不到此引用。</p>
            )}
            <div className="dialog-actions">
              <button onClick={actions.onLibrary}>
                <BookOpen />
                打开文献库
              </button>
              <button className="main-btn" onClick={actions.close}>
                返回正文
              </button>
            </div>
          </>
        ) : (
          <QuickCite {...actions} items={items} />
        )}
      </div>
    </Dialog>
  );
}
