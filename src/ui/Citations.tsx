import { useState } from 'react';
import { FileDown, PencilLine, Plus, Trash2 } from 'lucide-react';
import { checkCandidate, displayText, type Block, type Target } from '../document/model';
import {
  bibtex,
  detailsFrom,
  fields,
  keys,
  nextNumber,
  ordered,
  referenceText,
  withMarker,
  type Citation,
  type Details,
} from '../workspace/citations';
import type { Discussions } from '../workspace/discussions';
import type { Reference } from '../workspace/references';
import { Dialog, download } from './shared';

export type CitationTools = {
  target?: Target;
  blocks: Block[];
  onCite: (candidate: string) => void;
  onBibliography: (lines: string[]) => void;
};
type RecordAt = { source?: Reference; index: number };
export type CitationView = 'list' | RecordAt;
type Props = CitationTools & {
  discussions: Discussions;
  setView: (view?: CitationView) => void;
  close: () => void;
  remove: (source: Reference) => boolean;
};

export function Bibliography({ discussions, setView, onBibliography, close, blocks }: Props) {
  const [error, setError] = useState('');
  const all = ordered(discussions.library);
  const entries = all.map((item) => item.entry);
  const lines = ['参考文献', ...entries.map(referenceText)];
  const exists = blocks.some((block) => block.text.trim() === '参考文献');
  function append() {
    if (exists && !confirm('文中已有「参考文献」标题。仍要在末尾追加一份新列表吗？')) return;
    try {
      onBibliography(lines);
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法写入，请先下载参考文献。');
    }
  }
  return (
    <Dialog title="引用管理" close={() => setView()}>
      <div className="edit-body citation-panel">
        <div className="citation-top">
          <strong>参考文献 · {all.length}</strong>
          <button className="outline-btn" onClick={() => setView({ index: 0 })}>
            <Plus />
            手动录入
          </button>
        </div>
        {!all.length ? (
          <p className="hint">可直接录入书目信息，或返回文献库，点摘录旁的「引用」核对并保存条目。</p>
        ) : (
          <>
            <div className="citation-list">
              {all.map(({ source, entry }) => (
                <button key={entry.number} onClick={() => setView({ source, index: entry.index })}>
                  <span>{referenceText(entry)}</span>
                  <PencilLine />
                </button>
              ))}
            </div>
            <p className="hint">
              点条目可编辑或插入引用。编号按保存顺序分配。写入正文的是普通文字，修改条目后需手动更新正文。
            </p>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="dialog-actions">
              <button
                title="下载纯文本"
                onClick={() => download(lines.join('\n') + '\n', '参考文献.txt')}
              >
                <FileDown />
                TXT
              </button>
              <button title="下载 BibTeX" onClick={() => download(bibtex(entries), 'references.bib')}>
                <FileDown />
                BibTeX
              </button>
              <button className="main-btn" onClick={append}>
                追加到文末
              </button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

export function CitationEditor({
  at: { source, index },
  discussions,
  remove,
  setView,
  target,
  blocks,
  onCite,
  close,
}: Props & { at: RecordAt }) {
  const original = source?.citations?.find((c) => c.index === index);
  const [value, setValue] = useState<Details>(() => original ?? detailsFrom(source, index));
  const [number] = useState(() => original?.number ?? nextNumber(discussions.library, blocks));
  const [error, setError] = useState('');
  const entry: Citation = { ...value, number, index };
  for (const k of keys) entry[k] = entry[k].trim();
  const next = target && withMarker(target, number);
  const reason =
    !target || !next
      ? '先选中要标注的原文，才能插入引用。'
      : next === target.original
        ? '选文末尾已有此编号。'
        : checkCandidate(target, next);
  function save(insert: boolean) {
    try {
      if (source) {
        const entries = source.citations ?? [];
        discussions.updateCitations(source, [...entries.filter((c) => c.index !== index), entry]);
      } else {
        discussions.addReference({
          title: '手录条目 ' + number,
          manual: true,
          parts: [{ location: '书目信息', text: referenceText(entry).slice(0, 1600) }],
          citations: [entry],
        });
      }
      if (insert && next && !reason) {
        onCite(next);
        close();
      } else setView('list');
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败。');
    }
  }
  function discard() {
    if (!source || !original) return;
    if (source.manual) {
      if (!remove(source)) return;
    } else {
      if (!confirm('移除此引用条目？文献原文和正文中的编号会保留。')) return;
      discussions.updateCitations(
        source,
        source.citations!.filter((c) => c !== original),
      );
    }
    setView('list');
  }
  return (
    <Dialog title={'引用 [' + number + ']'} close={() => setView()}>
      <form
        className="edit-body citation-panel"
        onSubmit={(e) => {
          e.preventDefault();
          save(false);
        }}
      >
        <p className="hint">
          {source
            ? source.title + ' · ' + source.parts[index].location + '。请核对题名和出版信息。'
            : '手动录入的条目会加入本稿文献库。'}
        </p>
        {keys.map((k) => (
          <label key={k}>
            {fields[k][0]}
            <input
              required={k === 'title'}
              autoComplete="off"
              maxLength={fields[k][1]}
              value={value[k]}
              onChange={(e) => setValue({ ...value, [k]: e.target.value })}
            />
          </label>
        ))}
        <p className="citation-preview">{referenceText(entry)}</p>
        <p className="hint">
          {reason ?? (target && next && '插入到选文末尾 · ' + displayText(target, next).slice(-55))}
        </p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          {original && (
            <button
              type="button"
              className="citation-delete"
              aria-label="移除引用条目"
              onClick={discard}
            >
              <Trash2 />
            </button>
          )}
          <button type="submit" className={reason ? 'main-btn' : 'outline-btn'} disabled={!entry.title}>
            保存条目
          </button>
          <button
            type="button"
            className="main-btn"
            disabled={!!reason || !entry.title}
            onClick={() => save(true)}
          >
            插入 [{number}]
          </button>
        </div>
      </form>
    </Dialog>
  );
}
