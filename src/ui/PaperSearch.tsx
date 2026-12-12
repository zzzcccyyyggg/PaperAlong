import { useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import { displayText, targetFor, type Block, type Target } from '../document/model';

type Props = {
  blocks: Block[];
  version: number;
  onPick: (target: Target) => void;
};
export function PaperSearch({ blocks, version, onPick }: Props) {
  const [input, setInput] = useState('');
  const [limit, setLimit] = useState(30);
  const term = input.trim();
  const matches = useMemo(() => {
    if (!term) return [];
    const list = [];
    const lower = term.toLowerCase();
    for (const block of blocks) {
      const text = block.guards.length ? displayText(targetFor(block)) : block.text;
      const pos = text.toLowerCase().indexOf(lower);
      if (pos < 0) continue;
      list.push({ block, text, pos });
    }
    return list;
  }, [term, blocks, version]);
  function pick({ block, pos }: (typeof matches)[number]) {
    // Labels may represent many document characters, and lower-casing can
    // expand a code point. Only focus a substring with exact original offsets.
    const exact =
      !block.guards.length &&
      block.text.slice(pos, pos + term.length).toLowerCase() === term.toLowerCase();
    onPick(exact ? targetFor(block, pos, pos + term.length) : targetFor(block));
  }
  return (
    <>
      <label className="paper-query">
        <Search />
        <input
          type="search"
          placeholder="查找正文"
          aria-label="查找正文"
          maxLength={120}
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            setLimit(30);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter' && matches[0]) {
              e.preventDefault();
              pick(matches[0]);
            }
            if (e.key === 'Escape') setInput('');
          }}
        />
        {!!input && (
          <button aria-label="清除正文搜索" onClick={() => setInput('')}>
            <X />
          </button>
        )}
      </label>
      {term && (
        <div className="paper-results">
          <div role="status">
            {matches.length ? '找到 ' + matches.length + ' 处匹配' : '没有找到匹配内容'}
          </div>
          {matches.slice(0, limit).map(({ block, pos, text }) => (
            <button key={block.id} onClick={() => pick({ block, text, pos })}>
              <span>
                {pos > 16 ? '…' : ''}
                {text.slice(Math.max(0, pos - 16), pos)}
                <mark>{text.slice(pos, pos + term.length)}</mark>
                {text.slice(pos + term.length, pos + term.length + 32)}
                {pos + term.length + 32 < text.length ? '…' : ''}
              </span>
            </button>
          ))}
          {matches.length > limit && <button onClick={() => setLimit(limit + 30)}>查看更多</button>}
        </div>
      )}
    </>
  );
}
