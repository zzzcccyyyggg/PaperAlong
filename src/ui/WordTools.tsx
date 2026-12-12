import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Check,
  ChevronDown,
  Ellipsis,
  Italic,
  ListChevronsUpDown,
  Strikethrough,
  Subscript,
  Superscript,
  Table2,
  Underline,
  X,
  WrapText,
  Trash2,
} from 'lucide-react';
import { targetFor, type Block, type Manuscript, type Target } from '../document/model';
import { validateFont, type FontPatch, type FormatPatch } from '../document/format';
import { currentPassage, quotePassage, type Passage } from '../document/passage';
import { moveCaret, passageAt, textRange } from './body';
import { currentFormat, matches, isCaret, targetSpan, type TypingFormat } from './wordFormatView';
import './wordTools.css';

const sizes = new Map<number, string>([
  [42, '初号'],
  [36, '小初'],
  [26, '一号'],
  [24, '小一'],
  [22, '二号'],
  [18, '小二'],
  [16, '三号'],
  [15, '小三'],
  [14, '四号'],
  [12, '小四'],
  [11, ''],
  [10.5, '五号'],
  [9, '小五'],
  [7.5, '六号'],
  [6.5, '小六'],
  [5.5, '七号'],
  [5, '八号'],
]);
const fonts = [
  '宋体',
  '黑体',
  '楷体',
  '仿宋',
  '微软雅黑',
  '方正小标宋简体',
  '思源宋体',
  '思源黑体',
  'Times New Roman',
  'Arial',
  'Calibri',
  'Cambria',
  'Aptos',
  'Georgia',
  'Courier New',
];
const colors = [
  '#000000',
  '#444444',
  '#787878',
  '#B51E2C',
  '#BB5723',
  '#956F0C',
  '#17624B',
  '#126FA3',
  '#173B81',
  '#632B88',
];
const fills = [
  '#FFFFFF',
  '#F2F2F2',
  '#D9D9D9',
  '#FCE4D6',
  '#FFF2CC',
  '#E2EFDA',
  '#DDEBF7',
  '#D6E4EB',
  '#E6E0F4',
  '#F3DADD',
];
const alignments = [
  ['left', '左对齐', AlignLeft],
  ['center', '居中', AlignCenter],
  ['right', '右对齐', AlignRight],
  ['justify', '两端对齐', AlignJustify],
] as const;
type Menu = '字体' | '字号' | '字体颜色' | '行距和缩进' | '表格' | '更多格式';
type Props = {
  book: Manuscript;
  selection?: Target;
  scroll: RefObject<HTMLElement | null>;
  typing: RefObject<TypingFormat | undefined>;
  ime: RefObject<boolean>;
  locked: boolean;
  version: number;
  changed: (selection?: Target) => void;
  clearSelection: () => void;
  tip: (message: string) => void;
};

function palette(values: string[], label: string, choose: (value: string) => void, active?: string) {
  return (
    <div className="wf-colors">
      {values.map((value) => (
        <button
          key={value}
          title={value}
          aria-label={label + ' ' + value}
          aria-pressed={active?.toUpperCase() === value}
          style={{ backgroundColor: value }}
          onClick={() => choose(value)}
        />
      ))}
      <label title={'自定义' + label}>
        <input
          type="color"
          aria-label={'自定义' + label}
          defaultValue={active || values[0]}
          onChange={(e) => choose(e.currentTarget.value.toUpperCase())}
        />
      </label>
    </div>
  );
}

function TablePicker({
  table,
  action,
  format,
}: {
  table: Block[];
  action: (kind: 'insert' | 'resize' | 'after' | 'delete', rows: number, cols: number) => void;
  format: (patch: FormatPatch) => void;
}) {
  const first = table[0];
  const fresh = first?.cell && first.cell.table < 0;
  const [rows, setRows] = useState(String(first ? table.at(-1)!.cell!.row + 1 : 3));
  const [cols, setCols] = useState(String(first ? table.at(-1)!.cell!.col + 1 : 3));
  const [hover, setHover] = useState<[number, number]>();
  const r = Number(rows),
    c = Number(cols);
  return (
    <>
      {first && (
        <>
          <strong>表格边框</strong>
          <div className="wf-options">
            {(
              [
                ['grid', '全框线'],
                ['three', '三线表'],
                ['none', '无框线'],
              ] as const
            ).map(([key, text]) => (
              <button
                key={key}
                aria-pressed={(first.format?.tableBorder ?? (fresh ? 'grid' : undefined)) === key}
                onClick={() => format({ tableBorder: key })}
              >
                {text}
              </button>
            ))}
          </div>
          <strong>表格宽度</strong>
          <div className="wf-options">
            {[50, 75, 100].map((w) => (
              <button
                key={w}
                aria-pressed={(first.format?.tableWidth ?? (fresh ? 100 : undefined)) === w}
                onClick={() => format({ tableWidth: w })}
              >
                {w}%
              </button>
            ))}
          </div>
          <strong>单元格底色</strong>
          {palette(fills, '单元格底色', (cellFill) => format({ cellFill }))}
        </>
      )}
      {!first && (
        <>
          <strong>
            插入表格{' '}
            <span>
              {hover?.[0] ?? r} 行 × {hover?.[1] ?? c} 列
            </span>
          </strong>
          <div className="wf-grid" onMouseLeave={() => setHover(undefined)}>
            {Array.from({ length: 48 }, (_, i) => {
              const y = Math.floor(i / 8) + 1,
                x = (i % 8) + 1;
              return (
                <button
                  key={i}
                  aria-label={y + ' 行 ' + x + ' 列'}
                  className={y <= (hover?.[0] ?? r) && x <= (hover?.[1] ?? c) ? 'chosen' : ''}
                  onMouseEnter={() => setHover([y, x])}
                  onClick={() => action('insert', y, x)}
                />
              );
            })}
          </div>
        </>
      )}
      {(!first || fresh) && (
        <form
          className="wf-rows"
          onSubmit={(e) => {
            e.preventDefault();
            action(first ? 'resize' : 'insert', r, c);
          }}
        >
          <label>
            行
            <input
              aria-label="行数"
              required
              type="number"
              min={1}
              max={100}
              value={rows}
              onChange={(e) => setRows(e.target.value)}
            />
          </label>
          <label>
            列
            <input
              aria-label="列数"
              required
              type="number"
              min={1}
              max={30}
              value={cols}
              onChange={(e) => setCols(e.target.value)}
            />
          </label>
          <button className="main-btn">{first ? '调整行列' : '插入表格'}</button>
        </form>
      )}
      {fresh && (
        <div className="wf-options">
          <button onClick={() => action('after', r, c)}>
            <WrapText />
            表后写作
          </button>
          <button onClick={() => action('delete', r, c)}>
            <Trash2 />
            删除表格
          </button>
        </div>
      )}
      {!first && <small>表格插入在当前位置下方，保留已选文字。</small>}
      {first && !fresh && <small>导入的表格保留原有行列和合并关系。</small>}
    </>
  );
}

export function WordTools({
  book,
  selection,
  scroll,
  typing,
  ime,
  changed,
  clearSelection,
  locked,
  version,
  tip,
}: Props) {
  const holder = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<Menu>();
  const [custom, setCustom] = useState('');
  const [name, setName] = useState('');
  const [cursor, setCursor] = useState<Passage>();
  const [, update] = useState(0);
  const blocks = book.blocks;
  const editor = () => scroll.current?.querySelector<HTMLElement>('.manuscript');
  const native = () => {
    const root = editor();
    return root && passageAt(root, blocks);
  };
  const frozen = useRef<Passage>(undefined);
  function current() {
    if (frozen.current && currentPassage(blocks, frozen.current)) return frozen.current;
    const selected = selection && targetSpan(selection);
    if (selected && currentPassage(blocks, selected)) return selected;
    if (cursor && currentPassage(blocks, cursor) && isCaret(cursor)) return cursor;
    const b = blocks.find((b) => b.kind === 'prose' && !b.readonly) ?? blocks[0];
    return targetSpan(targetFor(b, 0, 0));
  }
  function read() {
    if (frozen.current && currentPassage(blocks, frozen.current)) return frozen.current;
    return native() || current();
  }
  const p = current();
  const positioned = !!selection || !!(cursor && isCaret(cursor) && currentPassage(blocks, cursor));
  const style = currentFormat(p, typing.current);
  const cell = p.first.cell;
  const table = cell ? blocks.filter((b) => b.cell?.table === cell.table) : [];
  const activeFont = positioned ? style.font : undefined;
  const size = positioned ? style.size : undefined;
  function remember() {
    if (ime.current) return;
    const pos = native();
    if (!pos) return;
    if (!matches(pos, typing.current)) typing.current = undefined;
    setCursor((prev) =>
      prev &&
      prev.first === pos.first &&
      prev.last === pos.last &&
      prev.start === pos.start &&
      prev.end === pos.end
        ? prev
        : pos,
    );
  }
  useLayoutEffect(() => {
    if (locked) return;
    // Native selection remains the authority while a drag or IME is active.
    const root = editor();
    document.addEventListener('selectionchange', remember);
    root?.addEventListener('keyup', remember);
    root?.addEventListener('pointerup', remember);
    return () => {
      document.removeEventListener('selectionchange', remember);
      root?.removeEventListener('keyup', remember);
      root?.removeEventListener('pointerup', remember);
    };
  }, [locked, book]);
  useLayoutEffect(() => {
    if (!locked) remember();
  }, [version, locked]);
  function dismiss() {
    frozen.current = undefined;
    setMenu(undefined);
  }
  function show(next: Menu, el: HTMLButtonElement) {
    if (menu === next) return dismiss();
    const at = read();
    frozen.current = at;
    setCursor(at);
    trigger.current = el;
    setMenu(next);
    setCustom('');
    setName('');
  }
  useLayoutEffect(() => {
    if (!menu) return;
    const node = panel.current!,
      bar = holder.current!;
    function place() {
      const rect = bar.getBoundingClientRect();
      const left = (trigger.current?.getBoundingClientRect().left ?? rect.left) - rect.left;
      node.style.left = Math.max(6, Math.min(rect.width - node.offsetWidth - 6, left)) + 'px';
      const vp = window.visualViewport;
      const bottom = vp ? vp.height + vp.offsetTop : window.innerHeight;
      node.style.maxHeight = Math.max(104, bottom - rect.bottom - 15) + 'px';
    }
    function outside(e: Event) {
      if (!bar.contains(e.target as Node)) dismiss();
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      dismiss();
      trigger.current?.focus({ preventScroll: true });
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(bar);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape, true);
    window.visualViewport?.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape, true);
      window.visualViewport?.removeEventListener('resize', place);
    };
  }, [menu]);

  function run(fn: () => void) {
    try {
      if (!ime.current && !locked) fn();
    } catch (e) {
      tip(e instanceof Error ? e.message : '无法在此处应用格式。');
    } finally {
      dismiss();
    }
  }
  function apply(patch: FormatPatch, fontOnly = false) {
    run(() => {
      const pos = read();
      const { first, last, start, end } = pos;
      const root = editor();
      if (!root) return;
      if (fontOnly && isCaret(pos)) {
        if (first.readonly) throw Error(first.readonly);
        validateFont(patch);
        const prev = matches(pos, typing.current) ? typing.current!.style : {};
        typing.current = { block: first, offset: start, style: { ...prev, ...patch } as FontPatch };
        setCursor(pos);
        update((n) => n + 1);
        clearSelection();
        moveCaret(root, { block: first, offset: start });
        return;
      }
      book.formatRange(first, start, last, end, patch);
      const after: Passage = {
        first: book.get(first.id),
        last: book.get(last.id),
        start,
        end,
        blocks: pos.blocks.map((b) => book.get(b.id)),
      };
      const t = after.first === after.last ? targetFor(after.first, start, end) : quotePassage(after);
      if (book.lastEdit) changed(isCaret(after) ? undefined : t);
      setCursor(after);
      if (isCaret(after)) moveCaret(root, { block: after.first, offset: start });
      else {
        const r = textRange(root, t);
        if (r) {
          root.focus({ preventScroll: true });
          getSelection()?.setBaseAndExtent(r.startContainer, r.startOffset, r.endContainer, r.endOffset);
        }
      }
    });
  }
  function font(patch: FontPatch) {
    apply(patch, true);
  }
  function tableAction(kind: 'insert' | 'resize' | 'after' | 'delete', rows: number, cols: number) {
    run(() => {
      const at = read();
      let dest: Block;
      if (kind === 'insert') dest = book.insertTable(at.last, rows, cols);
      else {
        const all = blocks.filter((b) => b.cell?.table === at.first.cell?.table);
        const first = all[0],
          last = all.at(-1)!;
        if (!first?.cell || first.cell.table >= 0) throw Error('请先点进新建的表格。');
        if (kind === 'resize') {
          book.resizeTable(first, rows, cols);
          dest = book.blocks.find((b) => b.cell?.table === first.cell!.table)!;
        } else if (kind === 'after') {
          const n = blocks.indexOf(last);
          if (!blocks[n + 1] || blocks[n + 1].cell) book.insertAfter(last, '');
          else {
            const root = editor();
            clearSelection();
            if (root) moveCaret(root, { block: blocks[n + 1], offset: 0 });
            return;
          }
          dest = blocks[n + 1];
        } else {
          if (!confirm('删除整张表格及其内容？可以撤销。')) return;
          dest = book.restore(first);
        }
      }
      typing.current = undefined;
      changed();
      setCursor(undefined);
      const root = editor();
      if (root && dest)
        moveCaret(root, { block: dest, offset: kind === 'delete' ? dest.text.length : 0 });
    });
  }

  useEffect(() => {
    const el = editor();
    if (!el || locked) return;
    function key(e: KeyboardEvent) {
      if (e.isComposing || ime.current || e.defaultPrevented) return;
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const pos = native();
        if (!pos?.first.cell) return;
        const line = el!.querySelector<HTMLElement>('[data-block="' + CSS.escape(pos.first.id) + '"]');
        const table = line?.closest('table'),
          cell = line?.closest('td');
        if (!table || !cell) return;
        const cells = Array.from(table.querySelectorAll('td'));
        const next = cells[cells.indexOf(cell) + (e.shiftKey ? -1 : 1)];
        const id = next?.querySelector<HTMLElement>('[data-block]')?.dataset.block;
        const dest = id && book.get(id);
        if (!dest) return;
        e.preventDefault();
        moveCaret(el!, { block: dest, offset: 0 });
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const k = e.key.toLowerCase();
      const property = k === 'b' ? 'bold' : k === 'i' ? 'italic' : k === 'u' ? 'underline' : undefined;
      if (property) {
        e.preventDefault();
        font({ [property]: !currentFormat(read(), typing.current)[property] });
      }
    }
    el.addEventListener('keydown', key);
    return () => el.removeEventListener('keydown', key);
  });

  function menuButton(label: Menu, content: ReactNode, cls = '') {
    return (
      <button
        className={cls}
        title={label}
        aria-label={label}
        aria-expanded={menu === label}
        onClick={(e) => show(label, e.currentTarget)}
      >
        {content}
      </button>
    );
  }
  const arrow = <ChevronDown className="wf-chevron" />;
  const bold = (
    <button
      title="加粗 (Ctrl+B)"
      aria-label="加粗"
      aria-pressed={positioned && style.bold}
      onClick={() => font({ bold: !style.bold })}
    >
      <Bold />
    </button>
  );
  const italic = (
    <button
      title="斜体 (Ctrl+I)"
      aria-label="斜体"
      aria-pressed={positioned && style.italic}
      onClick={() => font({ italic: !style.italic })}
    >
      <Italic />
    </button>
  );
  const underline = (
    <button
      title="下划线 (Ctrl+U)"
      aria-label="下划线"
      aria-pressed={positioned && style.underline}
      onClick={() => font({ underline: !style.underline })}
    >
      <Underline />
    </button>
  );
  const strike = (
    <button
      title="删除线"
      aria-label="删除线"
      aria-pressed={positioned && style.strike}
      onClick={() => font({ strike: !style.strike })}
    >
      <Strikethrough />
    </button>
  );
  const verticalTools = (
    <>
      <button
        title="上标"
        aria-label="上标"
        aria-pressed={positioned && style.vertical === 'super'}
        onClick={() => font({ vertical: style.vertical === 'super' ? 'baseline' : 'super' })}
      >
        <Superscript />
      </button>
      <button
        title="下标"
        aria-label="下标"
        aria-pressed={positioned && style.vertical === 'sub'}
        onClick={() => font({ vertical: style.vertical === 'sub' ? 'baseline' : 'sub' })}
      >
        <Subscript />
      </button>
    </>
  );
  const alignTools = alignments.map(([key, label, Icon]) => (
    <button
      key={key}
      title={label}
      aria-label={label}
      aria-pressed={positioned && style.alignment === key}
      onClick={() => apply({ alignment: key })}
    >
      <Icon />
    </button>
  ));
  const ink = palette(colors, '文字颜色', (color) => font({ color }), style.color);
  const spacing = (
    <>
      <strong>行距</strong>
      <div className="wf-options">
        {[1, 1.15, 1.5, 2].map((line) => (
          <button
            key={line}
            aria-pressed={!p.first.word?.linePt && p.first.word?.line === line}
            onClick={() => apply({ line })}
          >
            {line} 倍
          </button>
        ))}
      </div>
      <strong>首行缩进</strong>
      <div className="wf-options">
        {[0, 1, 2].map((firstLineEm) => (
          <button
            key={firstLineEm}
            aria-pressed={p.first.word?.firstLineEm === firstLineEm}
            onClick={() => apply({ firstLineEm })}
          >
            {firstLineEm ? firstLineEm + ' 字符' : '无缩进'}
          </button>
        ))}
      </div>
      {(['beforePt', 'afterPt'] as const).map((prop, i) => (
        <div key={prop}>
          <strong>{i ? '段后间距' : '段前间距'}</strong>
          <div className="wf-options">
            {[0, 6, 12, 18].map((n) => (
              <button
                key={n}
                aria-pressed={p.first.word?.[prop] === n}
                onClick={() => apply({ [prop]: n })}
              >
                {n} 磅
              </button>
            ))}
          </div>
        </div>
      ))}
    </>
  );
  return (
    <div
      ref={holder}
      className="wf"
      inert={locked}
      role="group"
      aria-label="Word 格式"
      onMouseDown={(e) => {
        if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
      }}
    >
      <div className="wf-bar">
        {menuButton(
          '字体',
          <>
            <span>{activeFont || (positioned ? '多种字体' : '字体')}</span>
            {arrow}
          </>,
          'wf-font',
        )}
        {menuButton(
          '字号',
          <>
            <span>
              {size
                ? (sizes.get(size) ? sizes.get(size) + ' · ' : '') + size
                : positioned
                  ? '多种字号'
                  : '字号'}
            </span>
            {arrow}
          </>,
          'wf-size',
        )}
        <i />
        {bold}
        <div className="wf-basic">
          {italic}
          {underline}
        </div>
        <div className="wf-wide">
          {strike}
          {verticalTools}
        </div>
        <div className="wf-normal">
          {menuButton(
            '字体颜色',
            <>
              <b style={{ borderColor: style.color }}>A</b>
              {arrow}
            </>,
            'wf-ink',
          )}
          <i />
          {alignTools}
          {menuButton(
            '行距和缩进',
            <>
              <ListChevronsUpDown />
              {arrow}
            </>,
            'wf-leading',
          )}
        </div>
        <div className="wf-extra">{menuButton('更多格式', <Ellipsis />)}</div>
        <i />
        {menuButton(
          '表格',
          <>
            <Table2 />
            <span>表格</span>
            {arrow}
          </>,
          'wf-table' + (cell ? ' in-cell' : ''),
        )}
      </div>
      {menu && (
        <div
          key={menu}
          className={'wf-panel' + (menu === '字体' || menu === '字号' ? ' wf-narrow' : '')}
          ref={panel}
        >
          <div className="wf-caption">
            {menu === '表格' ? (cell ? '表格设置' : '添加表格') : menu}
            <button aria-label="收起格式菜单" onClick={dismiss}>
              <X />
            </button>
          </div>
          {menu === '字体' && (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (name.trim()) font({ font: name.trim() });
                }}
              >
                <input
                  aria-label="输入字体名称"
                  placeholder="输入字体名称"
                  maxLength={64}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <button disabled={!name.trim()} aria-label="应用字体">
                  <Check />
                </button>
              </form>
              {[...new Set([...fonts, ...(activeFont ? [activeFont] : [])])].map((f) => (
                <button
                  key={f}
                  className="wf-item"
                  aria-pressed={f === activeFont}
                  onClick={() => font({ font: f })}
                >
                  <span style={{ fontFamily: '"' + f.replace(/["\\]/g, '') + '"' }}>{f}</span>
                  {f === activeFont && <Check />}
                </button>
              ))}
              <small>设备缺少字体时会使用替代字体，导出保留选定的名称。</small>
            </>
          )}
          {menu === '字号' && (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (custom) font({ sizePt: Number(custom) });
                }}
              >
                <input
                  aria-label="自定义字号"
                  placeholder="输入磅值"
                  inputMode="decimal"
                  type="number"
                  required
                  min="1"
                  max="512"
                  step="0.5"
                  value={custom}
                  onChange={(e) => setCustom(e.target.value)}
                />
                <button disabled={!custom} aria-label="应用字号">
                  <Check />
                </button>
              </form>
              {Array.from(sizes, ([v, n]) => (
                <button
                  key={v}
                  aria-label={n + v + '磅'}
                  className="wf-item"
                  aria-pressed={v === size}
                  onClick={() => font({ sizePt: v })}
                >
                  <span>{n || '11 pt'}</span>
                  <span>{v} 磅</span>
                </button>
              ))}
            </>
          )}
          {menu === '字体颜色' && ink}
          {menu === '行距和缩进' && spacing}
          {menu === '更多格式' && (
            <>
              <div className="wf-options">
                {italic}
                {underline}
                {strike}
                {verticalTools}
              </div>
              <strong>文字颜色</strong>
              {ink}
              <strong>对齐</strong>
              <div className="wf-options">{alignTools}</div>
              {spacing}
            </>
          )}
          {menu === '表格' && (
            <TablePicker table={table} action={tableAction} format={(patch) => apply(patch)} />
          )}
        </div>
      )}
    </div>
  );
}
