import { useLayoutEffect, useRef, useState } from 'react';
import { Check, PencilLine } from 'lucide-react';
import { checkCandidate, displayText, MAX_SELECTION, targetFor, type Target } from '../document/model';
import type { WritingDraft } from '../workspace/drafts';
import { committedText, pasteIntoField } from './paste';
import { GuardInfo } from './Assistant';

export type InlineEditor = {
  target: Target;
  cancel: () => void;
  status?: string;
  sync?: (draft: WritingDraft) => void;
  commit: (text: string) => void;
};

export function InlineEdit({ target, cancel, commit, sync, status }: InlineEditor) {
  const [value, setValue] = useState(target.original);
  const area = useRef<HTMLTextAreaElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const initial = useRef(true);
  const composing = useRef(false);
  function remember(field: HTMLTextAreaElement) {
    if (sync && !composing.current && field.value.length <= MAX_SELECTION * 2)
      sync({ target, value: field.value, start: field.selectionStart, end: field.selectionEnd });
  }
  const { block, start, end } = target;
  const error = checkCandidate(target, value);
  const valid = !error && value !== target.original;
  const partial = start > 0 || end < block.text.length;
  const prefix = start ? displayText(targetFor(block, 0, start)) : '';
  const suffix = end < block.text.length ? displayText(targetFor(block, end)) : '';
  useLayoutEffect(() => {
    const field = area.current!;
    field.style.height = 'auto';
    field.style.height = field.scrollHeight + 2 + 'px';
    if (initial.current) {
      field.focus({ preventScroll: true });
      field.setSelectionRange(value.length, value.length);
      initial.current = false;
    }
    form.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [value]);
  useLayoutEffect(() => {
    const keyboard = window.visualViewport;
    const follow = () => {
      if (!keyboard || !form.current) return;
      const box = form.current.getBoundingClientRect();
      const room = keyboard.height;
      const bottom = keyboard.offsetTop + room;
      const reading = form.current.closest<HTMLElement>('.reading');
      if (!reading) return;
      const hidden = Math.max(0, window.innerHeight - room - keyboard.offsetTop);
      reading.style.setProperty('--keyboard', hidden + 'px');
      form.current.style.setProperty('--visible', room + 'px');
      if (box.bottom > bottom - 10)
        reading.scrollBy(0, Math.min(box.bottom - bottom + 10, box.top - keyboard.offsetTop - 12));
    };
    const reading = form.current?.closest<HTMLElement>('.reading');
    keyboard?.addEventListener('resize', follow);
    return () => {
      keyboard?.removeEventListener('resize', follow);
      reading?.style.removeProperty('--keyboard');
    };
  }, []);
  return (
    <div className="inline-wrap" data-block={block.id}>
      {prefix && <div className="edit-context">{prefix}</div>}
      <form
        className="inline-edit"
        ref={form}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) commit(value);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
          }
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            if (valid) commit(value);
          }
        }}
      >
        <div className="edit-meta">
          <PencilLine />
          {partial ? '编辑选句' : '编辑选文'}
          <span>{displayText(target, value).length} 字</span>
        </div>
        <textarea
          onPaste={pasteIntoField}
          ref={area}
          aria-label="修改文字"
          rows={1}
          value={value}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={(e) => {
            composing.current = false;
            setValue(committedText(e.currentTarget));
            remember(e.currentTarget);
          }}
          onChange={(e) => {
            setValue(committedText(e.currentTarget, composing.current));
            remember(e.currentTarget);
          }}
          onSelect={(e) => remember(e.currentTarget)}
          maxLength={MAX_SELECTION * 2}
        />
        <GuardInfo target={target} />
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="inline-controls">
          <small className="not-mobile">{status ?? 'Ctrl / ⌘ + Enter 应用'}</small>
          <button type="button" onClick={cancel}>
            取消
          </button>
          <button type="submit" className="main-btn" disabled={!valid}>
            <Check />
            应用修改
          </button>
        </div>
      </form>
      {suffix && <div className="edit-context">{suffix}</div>}
    </div>
  );
}
