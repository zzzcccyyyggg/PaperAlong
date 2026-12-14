import { useEffect, useLayoutEffect, useRef, useState, memo } from 'react';
import { Quote, NotebookPen, PencilLine, Sparkles, X, WandSparkles } from 'lucide-react';
import katex from 'katex';
import { flushSync } from 'react-dom';
import type { CSSProperties } from 'react';
import { bindBody, moveCaret, passageAt, textRange, type Editing } from './body';
import { cellView } from './wordFormatView';
import { useWordPages, wordText, wordParagraph, wordRow } from './wordPages';
import type { WordLayout } from '../document/wordLayout';
import { quotePassage } from '../document/passage';
import './body.css';
import { SelectionTools, type QuickAction } from './SelectionTools';
import { citationMarkers } from '../workspace/citations';
import { Dialog } from './shared';
import { InlineEdit, type InlineEditor } from './InlineEdit';
import 'katex/dist/katex.min.css';
import {
  displayText,
  sameTarget,
  targetFor,
  type Block,
  type Guard,
  type RunStyle,
  type Target,
} from '../document/model';

function runStyle(s?: RunStyle): CSSProperties | undefined {
  if (!s) return;
  return {
    fontWeight: s.bold ? 'bold' : undefined,
    fontStyle: s.italic ? 'italic' : undefined,
    fontSynthesis: s.bold || s.italic ? 'weight style' : undefined,
    textDecoration:
      [s.underline && 'underline', s.strike && 'line-through'].filter(Boolean).join(' ') || undefined,
    verticalAlign: s.vertical,
    fontSize: s.vertical ? '0.78em' : undefined,
    lineHeight: s.vertical ? 0 : undefined,
  };
}

function Formula({ tex }: { tex: string }) {
  try {
    const html = katex.renderToString(tex, {
      trust: false,
      throwOnError: true,
      maxExpand: 500,
      maxSize: 12,
      strict: 'ignore',
    });
    return <span dangerouslySetInnerHTML={{ __html: html }} />;
  } catch {
    return <>{tex}</>;
  }
}

function Picture({ image }: { image: NonNullable<Guard['picture']> }) {
  const [url, setUrl] = useState('');
  const [zoom, setZoom] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const src = URL.createObjectURL(new Blob([Uint8Array.from(image.bytes)], { type: image.mime }));
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [image]);
  if (failed || !url) return <>〔插图 · 查看版式〕</>;
  return (
    <span className="figure" onClick={(e) => e.stopPropagation()}>
      <button type="button" aria-label="放大插图" onClick={() => setZoom(true)}>
        <img
          src={url}
          alt="论文插图"
          style={
            image.widthPt
              ? {
                  width: image.widthPt + 'pt',
                  aspectRatio: image.heightPt ? image.widthPt / image.heightPt : undefined,
                }
              : undefined
          }
          loading="lazy"
          onError={() => setFailed(true)}
        />
      </button>
      {zoom && (
        <Dialog title="查看插图" close={() => setZoom(false)}>
          <div className="full-figure">
            <img src={url} alt="论文插图" />
          </div>
        </Dialog>
      )}
    </span>
  );
}

type Sources = {
  numbers: ReadonlySet<number>;
  open: (number: number, block: Block) => void;
};

function Parts({ block, active, sources }: { block: Block; active?: Target; sources: Sources }) {
  const markers = citationMarkers(block, sources.numbers);
  const styles = block.word?.runs ?? block.styles;
  const ranges: { start: number; end: number; guard?: Guard; marker?: number; style?: RunStyle }[] = [];
  let pos = 0,
    run = 0,
    mark = 0,
    lock = 0;
  // Keep one plain text node per interval. A Word run can end inside an
  // atomic field or a citation. Neither may split into two interactive parts.
  while (pos < block.text.length) {
    while (styles && run < styles.length && styles[run].end <= pos) run++;
    const span = styles?.[run];
    const style = span && span.start <= pos ? span : undefined;
    const guard = block.guards[lock];
    const marker = markers[mark];
    if (guard?.start === pos) {
      ranges.push({ start: pos, end: guard.end, guard, style });
      lock++;
      pos = guard.end;
    } else if (marker?.start === pos) {
      ranges.push({ start: pos, end: marker.end, marker: marker.number, style });
      mark++;
      pos = marker.end;
    } else {
      const end = Math.min(
        block.text.length,
        ...[active?.start, active?.end, style?.end, span?.start, guard?.start, marker?.start].filter(
          (n): n is number => n !== undefined && n > pos,
        ),
      );
      ranges.push({ start: pos, end, style });
      pos = end;
    }
  }
  return ranges.map(({ start, end, guard, marker, style }) => {
    const selected = active && start >= active.start && end <= active.end;
    return (
      <span
        key={start}
        data-start={start}
        data-end={end}
        contentEditable={guard || marker ? false : undefined}
        data-guard={guard?.type}
        style={block.word && style ? wordText(style) : runStyle(style)}
        className={(selected ? 'highlight ' : '') + (marker ? 'citation-marker' : '')}
        title={guard ? '受保护内容 · 修改时保留' : marker ? '查看文献与摘录' : undefined}
        role={marker ? 'button' : undefined}
        aria-label={marker ? '查看引用 [' + marker + ']' : undefined}
        tabIndex={marker ? 0 : undefined}
        onClick={
          marker
            ? (e) => {
                e.stopPropagation();
                if (window.getSelection()?.isCollapsed) sources.open(marker, block);
              }
            : undefined
        }
        onKeyDown={
          marker
            ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  sources.open(marker, block);
                }
              }
            : undefined
        }
      >
        {guard?.picture ? (
          <Picture image={guard.picture} />
        ) : guard?.formula ? (
          <Formula tex={guard.formula} />
        ) : (
          (guard?.label ?? block.text.slice(start, end))
        )}
      </span>
    );
  });
}

type ReaderProps = {
  blocks: Block[];
  word?: WordLayout;
  zoom: number;
  version: number;
  editor?: InlineEditor;
  editing: Editing;
  fresh: boolean;
  onQuick: (action: QuickAction) => void;
  onCite: () => void;
  sources: Sources;
  hasDraft: boolean;
  active?: Target;
  noted: Set<string>;
  onSelect: (selection: Target) => void;
  onEdit: () => void;
  onAsk: () => void;
  onNote: () => void;
  onClear: () => void;
  onCaret: () => void;
};
// Native selection handles and Copy depend on the original text node surviving
// a drag. The CSS Highlight API can mark a subrange without splitting that node.
const customHighlight =
  typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';
const Line = memo(function Line({
  block,
  active,
  noted,
  sources,
}: {
  sources: Sources;
  block: Block;
  active?: Target;
  noted: boolean;
  appearance?: Block['word'];
}) {
  const Tag =
    block.kind === 'title'
      ? 'h1'
      : block.kind === 'heading'
        ? 'h2'
        : block.kind === 'subheading'
          ? 'h3'
          : 'p';
  return (
    <Tag
      className={'line ' + block.kind + (noted ? ' noted' : '')}
      style={
        block.word
          ? wordParagraph(block)
          : {
              textAlign: block.alignment,
              textIndent: block.firstLineEm ? block.firstLineEm + 'em' : undefined,
              paddingInlineStart:
                block.firstLineEm && block.firstLineEm < 0 ? -block.firstLineEm + 'em' : undefined,
            }
      }
      data-block={block.id}
      title={block.readonly}
      aria-label={block.kind === 'heading' ? displayText(targetFor(block)) : undefined}
    >
      {block.text ? <Parts block={block} active={active} sources={sources} /> : <br />}
    </Tag>
  );
});

export function Reader({
  blocks,
  word,
  zoom,
  version,
  editor,
  editing,
  fresh,
  onQuick,
  onCite,
  sources,
  hasDraft,
  active,
  noted,
  onSelect,
  onEdit,
  onAsk,
  onNote,
  onClear,
  onCaret,
}: ReaderProps) {
  const article = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const actions = useRef(editing);
  const [generation, redraw] = useState(0);
  const { pages, width } = useWordPages(body, word, blocks, zoom, generation, version, !!editor);
  // IME usually touches just one paragraph. Retire only its DOM nodes so
  // the rest of a long article (including decoded images) stays mounted.
  const epochs = useRef(new WeakMap<Block, number>());
  const [, refresh] = useState(0);
  useLayoutEffect(() => {
    actions.current = editing;
  });
  useLayoutEffect(() => {
    if (editor) return;
    return bindBody(
      body.current!,
      blocks,
      () => actions.current,
      (block) => {
        const host = body.current!;
        const tree = content.current!;
        // Composing across a selection can replace the wrapper itself.
        // React must find its original child before it can unmount that tree.
        if (host.childNodes.length !== 1 || host.firstChild !== tree) {
          host.replaceChildren(tree);
          block = undefined;
        }
        flushSync(() => {
          if (block) {
            epochs.current.set(block, (epochs.current.get(block) ?? 0) + 1);
            refresh((n) => n + 1);
          } else redraw((n) => n + 1);
        });
      },
    );
  }, [blocks, !!editor]);
  useLayoutEffect(() => {
    if (fresh && !editor) {
      const block = blocks.at(-1)!;
      moveCaret(body.current!, { block, offset: block.text.length });
    }
  }, []);
  const [picked, setPicked] = useState<Target>();
  const partial = !!(
    !editor &&
    customHighlight &&
    active &&
    (active.passage || active.start !== 0 || active.end !== active.block.text.length)
  );
  useLayoutEffect(() => {
    if (!partial || !active || !article.current) return;
    const range = textRange(article.current, active);
    if (range) CSS.highlights.set('paper-selection', new Highlight(range));
    return () => {
      CSS.highlights.delete('paper-selection');
    };
  }, [active, partial, sources, generation]);
  useEffect(() => {
    if (editor) {
      setPicked(undefined);
      return;
    }
    let timer: number;
    let dragging = false;
    const down = () => {
      dragging = true;
      clearTimeout(timer);
    };
    const up = () => {
      if (dragging) {
        dragging = false;
        check();
      }
    };
    function check() {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (dragging || document.querySelector('dialog[open]')) return;
        const root = body.current;
        if (!root || actions.current.ime.current) return;
        const pick = passageAt(root, blocks);
        if (!pick || (pick.first === pick.last && pick.start === pick.end)) {
          setPicked(undefined);
          return;
        }
        const t =
          pick.first === pick.last ? targetFor(pick.first, pick.start, pick.end) : quotePassage(pick);
        if (t.original.trim()) {
          setPicked(t);
          onSelect(t);
        }
      }, 110);
    }
    const el = article.current!;
    el.addEventListener('pointerdown', down);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
    document.addEventListener('selectionchange', check);
    return () => {
      clearTimeout(timer);
      el.removeEventListener('pointerdown', down);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      document.removeEventListener('selectionchange', check);
    };
  }, [blocks, onSelect, !!editor]);

  const line = (block: Block) =>
    editor?.target.block === block ? (
      <InlineEdit key={block.id} {...editor} />
    ) : (
      <Line
        key={block.id + '@' + (epochs.current.get(block) ?? 0)}
        block={block}
        appearance={block.word}
        active={!partial && active?.block === block ? active : undefined}
        sources={sources}
        noted={noted.has(block.id)}
      />
    );
  const items: React.ReactNode[] = [];
  let section = 0;
  function append(block: Block, node: React.ReactNode) {
    if (!word) return items.push(node);
    section = word.blocks.get(block.id)?.section ?? section;
    items.push(
      <div
        key={block.id}
        className="word-row"
        data-section={section}
        data-row={block.id}
        style={wordRow(word, section, width)}
      >
        {node}
      </div>,
    );
  }
  let i = 0;
  while (i < blocks.length) {
    const b = blocks[i++];
    if (!b.cell) append(b, line(b));
    else {
      const rows: Block[][][] = [];
      function put(c: Block) {
        const { row, col } = c.cell!;
        const cells = (rows[row] ??= []);
        (cells[col] ??= []).push(c);
      }
      put(b);
      while (blocks[i]?.cell?.table === b.cell.table) put(blocks[i++]);
      const table = word?.tables.get(b.cell.table);
      append(
        b,
        <div key={'table' + b.cell.table} className="table-scroll">
          <table
            style={{
              ...table?.style,
              ...(b.format?.tableWidth ? { width: b.format.tableWidth + '%' } : {}),
            }}
          >
            {table?.columns.length ? (
              <colgroup>
                {table.columns.map((w, n) => (
                  <col key={n} style={{ width: w + '%' }} />
                ))}
              </colgroup>
            ) : null}
            <tbody>
              {rows.map((r, j) => (
                <tr key={j}>
                  {r.map((cell, k) => {
                    const spec = table?.cells[j]?.[k];
                    if (spec?.rowSpan === 0) return null;
                    return (
                      <td
                        key={k}
                        rowSpan={spec?.rowSpan}
                        colSpan={spec?.colSpan}
                        style={cellView(b, cell[0], j, rows.length, spec)}
                      >
                        {cell.map(line)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
    }
  }
  return (
    <article
      ref={article}
      className={word ? 'paper word-paper' : 'paper'}
      onClick={(e) => {
        const root = body.current;
        if (
          editor ||
          !root ||
          e.target !== e.currentTarget ||
          e.clientY < root.getBoundingClientRect().bottom ||
          !getSelection()?.isCollapsed
        )
          return;
        const block = blocks.at(-1)!;
        onCaret();
        moveCaret(root, { block, offset: block.text.length });
      }}
    >
      <div
        className={word ? 'word-surface' : undefined}
        style={word ? { width: width + 'pt' } : undefined}
      >
        {word && <div aria-hidden="true" className="word-pages" ref={pages} />}
        <div
          ref={body}
          className="manuscript"
          role={editor ? undefined : 'textbox'}
          aria-label="论文正文"
          aria-multiline="true"
          onKeyUp={(e) => {
            if (
              !editor &&
              e.target === e.currentTarget &&
              !e.nativeEvent.isComposing &&
              /^(Arrow.*|Home|End|PageUp|PageDown|Escape|Tab)$/.test(e.key) &&
              getSelection()?.isCollapsed
            )
              onCaret();
          }}
          onClick={(event) => {
            if (
              editor ||
              !getSelection()?.isCollapsed ||
              !(event.target instanceof Element) ||
              event.target.closest('button,[role=button]')
            )
              return;
            onCaret();
            if (event.target === body.current) {
              const last = blocks.at(-1)!;
              const first = blocks[0];
              const lines = body.current.querySelectorAll('.line');
              if (event.clientY > lines[lines.length - 1].getBoundingClientRect().bottom)
                moveCaret(body.current, { block: last, offset: last.text.length });
              else if (event.clientY < lines[0].getBoundingClientRect().top)
                moveCaret(body.current, { block: first, offset: 0 });
            }
          }}
          contentEditable={!editor}
          suppressContentEditableWarning
          spellCheck={false}
        >
          <div ref={content} key={generation}>
            {items}
          </div>
        </div>
      </div>
      {active && !editor && sameTarget(picked, active) && (
        <SelectionTools
          target={active}
          range={textRange}
          onEdit={onEdit}
          onQuick={onQuick}
          onCite={onCite}
          close={() => setPicked(undefined)}
        />
      )}
      {active && !editor && (
        <div className="touch-tools">
          <>
            <button disabled={!!active.block.readonly} onClick={onEdit}>
              <PencilLine />
              {hasDraft ? '续写' : '编辑'}
            </button>
            <button onClick={onNote}>
              <NotebookPen />
              笔记
            </button>
            <button aria-label="快速引用" title="快速引用" onClick={onCite}>
              <Quote />
              <span>引用</span>
            </button>
          </>
          <button aria-label="选文助手" title="润色或扩写" onClick={() => onQuick('polish')}>
            <WandSparkles />
            {active.block.readonly ? '提问' : '润色'}
          </button>
          <button className="main-btn" aria-label="和 AI 讨论" onClick={onAsk}>
            <Sparkles />
            讨论
          </button>
          <button className="dismiss" onClick={onClear} aria-label="取消选择">
            <X />
          </button>
        </div>
      )}
    </article>
  );
}

export function Original({ data, tex }: { data: Uint8Array; tex: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState('');
  const [loading, setLoading] = useState(!tex);
  useEffect(() => {
    if (tex) return;
    let disposed = false;
    let destroy: (() => void) | undefined;
    void Promise.all([
      import('@docx-editor.dev/core'),
      import('@docx-editor.dev/core/styles/editor.css'),
    ])
      .then(([{ createDocxEditor }]) => {
        if (!root.current || disposed) return;
        const editor = createDocxEditor({
          document: Uint8Array.from(data).buffer,
          mode: 'view',
          fonts: [],
          zoomMode: 'auto',
        });
        destroy = () => editor.destroy();
        editor.attach(root.current);
        setLoading(false);
      })
      .catch(() => {
        if (!disposed) {
          setProblem('版式预览不可用，请返回正文或下载文件。');
          setLoading(false);
        }
      });
    return () => {
      disposed = true;
      destroy?.();
    };
  }, [data, tex]);
  if (tex) return <pre className="source">{new TextDecoder().decode(data)}</pre>;
  return (
    <div className="original">
      <div className="preview-info">
        {problem ||
          (loading ? '正在排版…' : '只读预览 · 替代字体可能影响分页，请在 Word 中确认最终版式')}
      </div>
      <div ref={root} className="native-page" />
    </div>
  );
}
