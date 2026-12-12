import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Check, FileText, FileUp, LibraryBig, Search, Trash2, X } from 'lucide-react';
import { MAX_CLIPS, readReference, type Clip, type Reference } from '../workspace/references';
import type { Discussions } from '../workspace/discussions';
import { Dialog } from './shared';
import { Bibliography, CitationEditor, type CitationTools, type CitationView } from './Citations';
import { recordStart } from '../workspace/citations';
import './library.css';

export function Passage({ text, query }: { text: string; query: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const hit = el.querySelector('mark');
    el.scrollTop = hit ? hit.offsetTop - el.clientHeight / 3 : 0;
  }, [query, text]);
  return (
    <span className="part-text" ref={box} tabIndex={0}>
      {at < 0 ? (
        text
      ) : (
        <>
          {text.slice(0, at)}
          <mark>{text.slice(at, at + query.length)}</mark>
          {text.slice(at + query.length)}
        </>
      )}
    </span>
  );
}

export function Library({
  discussions,
  close,
  preview,
  ...tools
}: CitationTools & {
  discussions: Discussions;
  close: () => void;
  preview: boolean;
}) {
  const { library, current } = discussions;
  const chooser = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const controller = useRef<AbortController>(undefined);
  useEffect(() => () => controller.current?.abort(), []);
  const [loading, setLoading] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [filter, setFilter] = useState<Reference>();
  const [picked, setPicked] = useState(preview);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(20);
  const [clips, setClips] = useState(current.clips);
  const [citations, setCitations] = useState<CitationView>();
  const [drag, setDrag] = useState(false);
  const results = useMemo(() => {
    if (picked) return clips;
    const q = query.trim().toLowerCase();
    const matches: Clip[] = [];
    for (const source of filter ? [filter] : library) {
      const all = !q || source.title.toLowerCase().includes(q);
      for (const part of source.parts) {
        if (all || part.text.toLowerCase().includes(q) || part.location.toLowerCase().includes(q))
          matches.push({ source, part });
      }
    }
    return matches;
  }, [library, filter, query, picked, clips]);
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
    setLimit(20);
  }, [query, filter, picked, library]);

  async function importFiles(files: File[]) {
    if (loading || !files.length) return;
    setErrors([]);
    setPicked(false);
    setQuery('');
    setFilter(undefined);
    const job = new AbortController();
    controller.current = job;
    const failed: string[] = [];
    for (const file of files) {
      setLoading(file.name);
      try {
        const source = await readReference(file, job.signal);
        if (job.signal.aborted) return;
        discussions.addReference(source);
      } catch (error) {
        if (job.signal.aborted) return;
        failed.push(file.name + ' · ' + (error instanceof Error ? error.message : '导入失败'));
      }
    }
    controller.current = undefined;
    setErrors(failed);
    setLoading('');
  }

  function remove(source: Reference) {
    if (
      !confirm(
        '从本稿移除「' + source.title + '」的文字、引用条目及待发摘录？已有问答和正文编号会保留。',
      )
    )
      return false;
    if (filter === source) setFilter(undefined);
    setClips(clips.filter((c) => c.source !== source));
    discussions.removeReference(source);
    return true;
  }
  const actions = { ...tools, discussions, setView: setCitations, close, remove };

  return (
    <Dialog title="参考文献" close={close}>
      <div
        className={'library' + (drag ? ' dragging' : '')}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDrag(false);
          void importFiles(Array.from(e.dataTransfer.files));
        }}
      >
        <input
          hidden
          multiple
          type="file"
          aria-label="选择文献文件"
          accept=".pdf,.docx,.txt,.md,.bib,.ris"
          ref={chooser}
          onChange={(e) => {
            void importFiles(Array.from(e.target.files ?? []));
            e.target.value = '';
          }}
        />
        <div className="library-tools">
          <label>
            <Search />
            <input
              type="search"
              aria-label="搜索文献"
              placeholder="搜索文件名、正文或条目"
              maxLength={160}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPicked(false);
              }}
            />
          </label>
          <button className="outline-btn" disabled={!!loading} onClick={() => setCitations('list')}>
            引用管理
          </button>
          <button className="main-btn" disabled={!!loading} onClick={() => chooser.current?.click()}>
            <FileUp />
            导入文献
          </button>
        </div>
        {loading && (
          <p role="status" className="library-status">
            正在本机提取 · {loading}
          </p>
        )}
        {errors.length > 0 && (
          <div role="alert" className="library-status error">
            <button aria-label="忽略提示" onClick={() => setErrors([])}>
              <X />
            </button>
            {errors.map((error, i) => (
              <p key={i}>{error}</p>
            ))}
          </div>
        )}
        {library.length ? (
          <div className="sources">
            <div className="shelf">
              <button
                aria-pressed={!filter && !picked}
                onClick={() => {
                  setFilter(undefined);
                  setPicked(false);
                }}
              >
                <LibraryBig />
                全部文献 <small>{library.length}</small>
              </button>
              {library.map((r) => (
                <div key={r.title} className="source-name">
                  <button
                    title={r.title}
                    aria-pressed={filter === r && !picked}
                    onClick={() => {
                      setFilter(r);
                      setPicked(false);
                    }}
                  >
                    <FileText />
                    <span>{r.title}</span>
                  </button>
                  <button aria-label={'移除文献 ' + r.title} title="移除文献" onClick={() => remove(r)}>
                    <Trash2 />
                  </button>
                </div>
              ))}
            </div>
            <div className="parts" ref={list}>
              <div className="parts-heading">
                <strong>{picked ? '本轮摘录' : filter?.title || '全部文献'}</strong>
                <span>{results.length} 个片段</span>
              </div>
              {results.slice(0, limit).map(({ source, part }) => {
                const on = clips.some((c) => c.part === part);
                const position = source.parts.indexOf(part);
                const index = recordStart(source, position);
                const entry = source.citations?.find((c) => c.index === index);
                return (
                  <div
                    key={JSON.stringify([source.title, position])}
                    className={'part' + (on ? ' checked' : '')}
                  >
                    <label>
                      <span className="part-head">
                        <input
                          type="checkbox"
                          aria-label={source.title + ' · ' + part.location}
                          checked={on}
                          disabled={!on && clips.length >= MAX_CLIPS}
                          onChange={() => {
                            setClips(
                              on ? clips.filter((c) => c.part !== part) : [...clips, { source, part }],
                            );
                          }}
                        />
                        <strong>{source.title}</strong>
                        <span>{part.location}</span>
                      </span>
                      <Passage text={part.text} query={picked ? '' : query.trim()} />
                    </label>
                    <button
                      className="cite-part"
                      disabled={!!loading}
                      onClick={() => setCitations({ source, index })}
                    >
                      {entry ? '引用 [' + entry.number + ']' : '引用'}
                    </button>
                  </div>
                );
              })}
              {limit < results.length && (
                <button className="outline-btn" onClick={() => setLimit(limit + 20)}>
                  显示更多
                </button>
              )}
              {!results.length && (
                <p className="hint">
                  {picked ? '尚未勾选摘录。可返回文献列表选择。' : '没有匹配的片段，请尝试其他关键词。'}
                </p>
              )}
            </div>
          </div>
        ) : (
          <button
            className="drop-reference"
            onClick={() => chooser.current?.click()}
            disabled={!!loading}
          >
            <BookOpen />
            <strong>选择或拖入参考文献</strong>
            <span>PDF · DOCX · TXT · Markdown · BibTeX · RIS</span>
            <span>每份最多 20 MB，扫描件请先识别文字</span>
          </button>
        )}
        <div className="library-footer">
          <p className="hint">
            <label className="library-auto">
              <input
                type="checkbox"
                checked={discussions.autoSearch}
                onChange={(e) => discussions.setAutoSearch(e.target.checked)}
              />
              自动检索本稿文献
            </label>
            本机提取文字。开启后按问题与选文发送至多 {MAX_CLIPS} 段，含文件名与位置。手动选取时只发所选。
          </p>
          <div>
            <button aria-pressed={picked} onClick={() => setPicked(!picked)} disabled={!library.length}>
              {picked ? '返回文献' : '预览已选'} {clips.length} / {MAX_CLIPS}
            </button>
            <button
              className="main-btn"
              disabled={!!loading}
              onClick={() => {
                discussions.setClips(clips);
                close();
              }}
            >
              <Check />
              {clips.length ? '附到本轮' : '完成'}
            </button>
          </div>
        </div>
      </div>
      {citations === 'list' ? (
        <Bibliography {...actions} />
      ) : (
        citations && <CitationEditor {...actions} at={citations} />
      )}
    </Dialog>
  );
}
