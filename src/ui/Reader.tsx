import { useEffect, useLayoutEffect, useRef, useState, memo } from 'react';
import { NotebookPen, PencilLine, Sparkles, X } from 'lucide-react';
import katex from 'katex';
import { Dialog } from './shared';
import { InlineEdit, type InlineEditor } from './InlineEdit';
import 'katex/dist/katex.min.css';
import { displayText, targetFor, type Block, type Guard, type Target } from '../document/model';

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
        <img src={url} alt="论文插图" loading="lazy" onError={() => setFailed(true)} />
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

function Parts({ block, active }: { block: Block; active?: Target }) {
  const ranges: { start: number; end: number; guard?: Guard }[] = [];
  let pos = 0;
  function plain(end: number) {
    const breaks = [active?.start, active?.end, end];
    for (const i of breaks)
      if (i !== undefined && i > pos && i <= end) {
        ranges.push({ start: pos, end: i });
        pos = i;
      }
  }
  for (const g of block.guards) {
    plain(g.start);
    ranges.push({ start: g.start, end: g.end, guard: g });
    pos = g.end;
  }
  plain(block.text.length);
  return ranges.map(({ start, end, guard }) => {
    const selected = active && start >= active.start && end <= active.end;
    return (
      <span
        key={start}
        data-start={start}
        data-end={end}
        data-guard={guard?.type}
        className={selected ? 'highlight' : ''}
        title={guard ? '受保护内容 · 修改时保留' : undefined}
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

// All offsets are native UTF-16 positions. A field's visible label may cover a
// single DOCX unit, and rendered math may contain several presentation nodes.
function offset(node: Node, n: number, box: HTMLElement, end: boolean) {
  if (node === box)
    return Number(
      box.children[n]?.getAttribute('data-start') ?? box.lastElementChild?.getAttribute('data-end') ?? 0,
    );
  const part = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>(
    '[data-start]',
  );
  if (!part || !box.contains(part)) return null;
  const start = Number(part.dataset.start);
  if (part.dataset.guard) return end ? Number(part.dataset.end) : start;
  if (node.nodeType === Node.TEXT_NODE) return start + n;
  return n ? Number(part.dataset.end) : start;
}

function pickedRange() {
  const sel = window.getSelection();
  if (!sel?.rangeCount || sel.isCollapsed) return;
  const r = sel.getRangeAt(0);
  const container = (n: Node) =>
    (n instanceof Element ? n : n.parentElement)?.closest<HTMLElement>('[data-block]');
  const box = container(r.startContainer);
  const last = container(r.endContainer);
  if (!box && !last) return;
  if (!box || box !== last) return 'multiple';
  const start = offset(r.startContainer, r.startOffset, box, false);
  const end = offset(r.endContainer, r.endOffset, box, true);
  if (start == null || end == null || start >= end) return;
  return { id: box.dataset.block!, start, end };
}

type ReaderProps = {
  blocks: Block[];
  editor?: InlineEditor;
  hasDraft: boolean;
  active?: Target;
  noted: Set<string>;
  onSelect: (selection: Target) => void;
  onEdit: () => void;
  onAsk: () => void;
  onNote: () => void;
  onClear: () => void;
  onMultiple: () => void;
  onAppend?: () => void;
  composing: boolean;
};
// Native selection handles and Copy depend on the original text node surviving
// a drag. The CSS Highlight API can mark a subrange without splitting that node.
const customHighlight =
  typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';
function paintRange(article: HTMLElement, active: Target) {
  const block = article.querySelector('[data-block="' + CSS.escape(active.block.id) + '"]');
  if (!block) return;
  const range = new Range();
  for (const part of block.querySelectorAll<HTMLElement>('[data-start]')) {
    const a = Number(part.dataset.start),
      b = Number(part.dataset.end);
    if (a <= active.start && active.start < b) {
      if (part.dataset.guard) range.setStartBefore(part);
      else range.setStart(part.firstChild!, active.start - a);
    }
    if (a < active.end && active.end <= b) {
      if (part.dataset.guard) range.setEndAfter(part);
      else range.setEnd(part.firstChild!, active.end - a);
    }
  }
  CSS.highlights.set('paper-selection', new Highlight(range));
}

const noop = () => {};
const Line = memo(function Line({
  block,
  active,
  noted,
  onSelect,
}: {
  block: Block;
  active?: Target;
  noted: boolean;
  onSelect: ReaderProps['onSelect'];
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
      data-block={block.id}
      aria-label={block.kind === 'heading' ? displayText(targetFor(block)) : undefined}
      onClick={() => {
        if (window.getSelection()?.isCollapsed && block.text.trim()) onSelect(targetFor(block));
      }}
    >
      <Parts block={block} active={active} />
    </Tag>
  );
});

export function Reader({
  blocks,
  editor,
  hasDraft,
  active,
  noted,
  onSelect,
  onEdit,
  onAsk,
  onNote,
  onClear,
  onMultiple,
  onAppend,
  composing,
}: ReaderProps) {
  const article = useRef<HTMLElement>(null);
  const partial = !!(
    !editor &&
    customHighlight &&
    active &&
    (active.start !== 0 || active.end !== active.block.text.length)
  );
  useLayoutEffect(() => {
    if (!partial || !active || !article.current) return;
    paintRange(article.current, active);
    return () => {
      CSS.highlights.delete('paper-selection');
    };
  }, [active, partial]);
  useEffect(() => {
    if (editor) return;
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
        if (dragging) return;
        const pick = pickedRange();
        if (pick === 'multiple') {
          onMultiple();
          return;
        }
        if (!pick) return;
        const b = blocks.find((p) => p.id === pick.id);
        if (b && b.text.slice(pick.start, pick.end).trim()) onSelect(targetFor(b, pick.start, pick.end));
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
  }, [blocks, onSelect, onMultiple, editor]);

  const line = (block: Block) =>
    editor?.target.block === block ? (
      <InlineEdit key={block.id} {...editor} />
    ) : (
      <Line
        key={block.id}
        block={block}
        active={!partial && active?.block === block ? active : undefined}
        onSelect={editor ? noop : onSelect}
        noted={noted.has(block.id)}
      />
    );
  const items = [];
  let i = 0;
  while (i < blocks.length) {
    const b = blocks[i++];
    if (!b.cell) items.push(line(b));
    else {
      const rows: Block[][][] = [];
      function put(c: Block) {
        const { row, col } = c.cell!;
        const cells = (rows[row] ??= []);
        (cells[col] ??= []).push(c);
      }
      put(b);
      while (blocks[i]?.cell?.table === b.cell.table) put(blocks[i++]);
      items.push(
        <div key={'table' + b.cell.table} className="table-scroll">
          <table>
            <tbody>
              {rows.map((r, j) => (
                <tr key={j}>
                  {r.map((cell, k) => (
                    <td key={k}>{cell.map(line)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
    }
  }
  return (
    <article ref={article} className="paper">
      {items}
      <div className="paper-end">
        {onAppend && !editor ? (
          <button onClick={onAppend} className="append-text">
            <PencilLine />
            {composing ? '继续写新段落' : '在文末添加段落'}
          </button>
        ) : (
          '◆'
        )}
      </div>
      {active && !editor && (
        <div className="touch-tools">
          <button disabled={!!active.block.readonly} onClick={onEdit}>
            <PencilLine />
            {hasDraft ? '续写' : '编辑'}
          </button>
          <button onClick={onNote}>
            <NotebookPen />
            笔记
          </button>
          <button className="main-btn" onClick={onAsk}>
            <Sparkles />和 AI 讨论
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
