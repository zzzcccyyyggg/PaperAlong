import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from 'react';
import type { Block, WordFont } from '../document/model';
import type { WordLayout, WordPage } from '../document/wordLayout';
import './wordPages.css';

const px = (pt: number) => (pt * 96) / 72;
const length = (value?: number) => (value === undefined ? undefined : value + 'pt');

function families(style: WordFont) {
  const fonts: string[] = [];
  function add(font?: string) {
    if (font && !font.startsWith('+')) fonts.push('"' + font.replace(/[\\"\r\n\f]/g, '') + '"');
  }
  add(style.font);
  const sans = /arial|calibri|aptos|helvetica|sans/i.test(style.font ?? '');
  if (/times new roman/i.test(style.font ?? '')) add('Liberation Serif');
  if (/arial/i.test(style.font ?? '')) add('Liberation Sans');
  add(style.eastAsia);
  const chineseSans = /黑|雅|YaHei|SimHei|HeiTi|Gothic|sans|PingFang/i.test(
    style.eastAsia || style.font || '',
  );
  add(chineseSans ? 'PingFang SC' : 'Songti SC');
  add(chineseSans ? 'Microsoft YaHei' : 'SimSun');
  add(chineseSans ? 'Noto Sans CJK SC' : 'Noto Serif CJK SC');
  fonts.push(sans ? 'sans-serif' : 'serif');
  return fonts.join(',');
}

export function wordText(s: WordFont): CSSProperties {
  return {
    fontFamily: families(s),
    fontSize: s.vertical ? (s.sizePt ? length(s.sizePt * 0.67) : '.67em') : length(s.sizePt),
    fontWeight: s.bold ? 700 : 400,
    fontStyle: s.italic ? 'italic' : 'normal',
    fontVariantCaps: s.smallCaps ? 'small-caps' : 'normal',
    textTransform: s.caps ? 'uppercase' : 'none',
    color: s.color,
    backgroundColor: s.background,
    letterSpacing: length(s.spacingPt),
    textDecoration:
      [s.underline ? 'underline' : '', s.strike ? 'line-through' : ''].filter(Boolean).join(' ') ||
      undefined,
    verticalAlign: s.vertical,
    lineHeight: s.vertical ? 0 : undefined,
  };
}

const indent = (em?: number, pt?: number) => (em !== undefined ? em + 'em' : length(pt));
export function wordParagraph(block: Block): CSSProperties {
  const s = block.word!;
  const font = s.sizePt ?? 11;
  const line =
    s.linePt != null && s.lineRule !== 'auto'
      ? length(s.lineRule === 'exact' ? s.linePt : Math.max(s.linePt, font * 1.2))
      : 1.2 * (s.line ?? 1);
  return {
    fontFamily: families(s),
    fontSize: length(s.sizePt),
    fontWeight: s.bold ? 700 : 400,
    fontStyle: s.italic ? 'italic' : 'normal',
    color: s.color,
    backgroundColor: s.shading,
    lineHeight: line,
    textAlign: block.alignment ?? 'left',
    textIndent: indent(s.firstLineEm, s.firstLinePt),
    marginInlineStart: indent(s.leftEm, s.leftPt),
    marginInlineEnd: indent(s.rightEm, s.rightPt),
    marginTop: block.cell ? length(s.beforePt) : undefined,
    marginBottom: block.cell ? length(s.afterPt) : undefined,
  };
}

export function wordRow(layout: WordLayout, section: number, width: number): CSSProperties {
  const page = layout.pages[section];
  return {
    width: length(page.width - page.left - page.right),
    marginLeft: length((width - page.width) / 2 + page.left),
  };
}
type Sheet = { page: WordPage; y: number; height: number; first: boolean };
const gap = 20;

// The paper, header and footer sit behind the single editing host. They
// never participate in native selection, clipboard text or AI requests.
function drawSheets(layer: HTMLElement, sheets: Sheet[], width: number) {
  const content = document.createDocumentFragment();
  let number = 0;
  for (const [index, { page, y, height, first }] of sheets.entries()) {
    number = first && page.numberStart !== undefined ? page.numberStart : number + 1;
    const sheet = document.createElement('div');
    sheet.className = 'word-sheet';
    const num = index + 1;
    sheet.dataset.page = String(num);
    Object.assign(sheet.style, {
      top: y + 'px',
      left: length((width - page.width) / 2),
      width: length(page.width),
      height: height + 'px',
    });
    for (const header of [true, false]) {
      const ordinary = header ? page.header : page.footer;
      const even = header ? page.evenHeader : page.evenFooter;
      const initial = header ? page.firstHeader : page.firstFooter;
      const text = (first ? initial : undefined) ?? (num % 2 === 0 ? even : undefined) ?? ordinary;
      if (!text) continue;
      const part = document.createElement('div');
      part.className = header ? 'word-header' : 'word-footer';
      const pieces = text
        .replaceAll('{page}', String(number))
        .replaceAll('{pages}', String(sheets.length))
        .split('\t');
      for (const value of pieces) {
        const span = document.createElement('span');
        span.textContent = value;
        part.append(span);
      }
      Object.assign(part.style, {
        left: length(page.left),
        right: length(page.right),
        [header ? 'top' : 'bottom']: length(header ? page.headerTop : page.footerBottom),
      });
      sheet.append(part);
    }
    content.append(sheet);
  }
  layer.replaceChildren(content);
}

// Measure the actual browser fonts after applying the source widths. Place
// page breaks with leading space instead of moving live React/IME nodes
// between parents. An indivisible, over-height item can extend its sheet.
function arrange(
  host: HTMLElement,
  layer: HTMLElement,
  layout: WordLayout,
  blocks: Block[],
  width: number,
  scale: number,
) {
  const rows = Array.from(host.querySelectorAll<HTMLElement>(':scope > div > .word-row'));
  if (!rows.length) return;
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const metrics = rows.map((el) => {
    const id = el.dataset.row!;
    const b = byId.get(id)!;
    const spec = layout.blocks.get(id);
    return {
      el,
      b,
      spec,
      section: Number(el.dataset.section),
      height: el.getBoundingClientRect().height / scale,
    };
  });
  const sheets: Sheet[] = [];
  let cursor = 0,
    section = -1,
    prevAfter = 0,
    force = false,
    hadContent = false;
  let sheet: Sheet;
  function nextPage(index: number) {
    const page = layout.pages[index];
    const prev = sheets.at(-1);
    sheet = {
      page,
      y: prev ? prev.y + prev.height + gap : 0,
      height: px(page.height),
      first: index !== section,
    };
    section = index;
    sheets.push(sheet);
    hadContent = false;
    prevAfter = 0;
    return sheet.y + px(page.top);
  }
  let y = nextPage(metrics[0].section);
  const gaps: number[] = [];
  for (const [i, { b, spec, section: index, height }] of metrics.entries()) {
    const isNew = index !== section;
    if (hadContent && (force || spec?.breakBefore)) y = nextPage(index);
    else if (isNew) section = index;
    const before = px(b.cell ? 0 : (b.word?.beforePt ?? 0));
    const after = px(b.cell ? 0 : (b.word?.afterPt ?? 0));
    let space = Math.max(prevAfter, before) + px(spec?.blankBefore ?? 0);
    const next = metrics[i + 1];
    const keep =
      next && (b.kind === 'heading' || b.kind === 'subheading') ? Math.min(55, next.height) + after : 0;
    if (
      hadContent &&
      y + space + height + keep > sheet!.y + sheet!.height - px(sheet!.page.bottom) + 0.5
    ) {
      y = nextPage(index);
      space = 0;
    }
    y += space;
    gaps.push(y - cursor);
    cursor = y += height;
    sheet!.height = Math.max(sheet!.height, y - sheet!.y + px(sheet!.page.bottom));
    hadContent = true;
    prevAfter = after;
    force = !!spec?.breakAfter;
  }
  for (const [i, { el }] of metrics.entries()) {
    const margin = gaps[i] + 'px';
    if (el.style.marginTop !== margin) el.style.marginTop = margin;
  }
  host.style.minHeight = sheet!.y + sheet!.height + 'px';
  const signature = sheets.map((s) => [s.y, s.height, layout.pages.indexOf(s.page)].join(',')).join('|');
  if (layer.dataset.layout !== signature) {
    layer.dataset.layout = signature;
    drawSheets(layer, sheets, width);
  }
}

export function useWordPages(
  host: RefObject<HTMLDivElement | null>,
  layout: WordLayout | undefined,
  blocks: Block[],
  ratio: number,
  generation: number,
  version: number,
  inline: boolean,
) {
  const pages = useRef<HTMLDivElement>(null);
  const width = layout ? Math.max(...layout.pages.map((p) => p.width)) : 0;
  const measure = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    const root = host.current;
    const layer = pages.current;
    const surface = root?.parentElement;
    const area = root?.closest<HTMLElement>('.reading');
    if (!layout || !layer || !surface || !root || !area) return;
    const editor = root;
    let frame = 0;
    function update() {
      if (!surface || !area || !layer || !layout) return;
      const css = getComputedStyle(area);
      const available =
        area.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) - 2;
      if (available < 1) return;
      const scale = ratio === 0 ? Math.min(1, available / px(width)) : ratio;
      surface.style.zoom = String(scale);
      arrange(editor, layer, layout, blocks, width, scale);
    }
    measure.current = update;
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          update();
        });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(area);
    observer.observe(root);
    root.addEventListener('load', schedule, true);
    document.fonts?.addEventListener('loadingdone', schedule);
    return () => {
      measure.current = () => {};
      observer.disconnect();
      cancelAnimationFrame(frame);
      root.removeEventListener('load', schedule, true);
      document.fonts?.removeEventListener('loadingdone', schedule);
    };
  }, [layout, blocks, width, ratio]);
  useLayoutEffect(() => measure.current(), [layout, ratio, generation, version, inline]);
  return { pages, width };
}
