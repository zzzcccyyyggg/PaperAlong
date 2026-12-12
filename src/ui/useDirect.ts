import { useState } from 'react';
import {
  checkCandidate,
  MAX_SELECTION,
  targetFor,
  type Block,
  type Manuscript,
  type Target,
} from '../document/model';
import { canType, changedRange } from '../document/direct';
import type { WritingDraft, WritingDrafts } from '../workspace/drafts';
import type { DirectEditor, Typing } from './Direct';

type Actions = {
  book: Manuscript;
  drafts: WritingDrafts;
  keep: (d: WritingDraft) => void;
  select: (t: Target) => void;
  write: (t: Target) => void;
  changed: () => void;
  append?: (id: string) => void;
  ask: () => void;
  tip: (message: string) => void;
};

// Treat a continuous typing session as one undo step. Drafts use the same
// anchors as the focused writer so they survive a cloud save mid-paragraph.
export function useDirect({ book, drafts, keep, select, write, changed, append, ask, tip }: Actions) {
  const [enabled, setEnabled] = useState(false);
  const [typing, setTyping] = useState<Typing>();
  function save() {
    if (!typing || typing.composing) return;
    const { target, value } = typing;
    const issue = checkCandidate(target, value);
    if (issue) {
      tip(issue);
      return;
    }
    if (book.get(target.block.id) !== target.block) {
      tip('本段已变化，请先保留草稿。');
      return;
    }
    let updated = target.block;
    if (value !== target.original) {
      const { target: part, replacement } = changedRange(target.block, value);
      updated = book.apply(part, replacement);
      drafts.remove(target);
      changed();
    }
    setTyping(undefined);
    return updated;
  }
  function start(block: Block, offset: number) {
    if (typing && !save()) return;
    const target = targetFor(block);
    select(target);
    if (block.readonly) return tip(block.readonly);
    if (drafts.find(target) || !canType(block) || !plainTextSupported()) {
      write(target);
      return;
    }
    setTyping({ target, offset, value: block.text });
  }
  function adjacent(delta: 1 | -1) {
    if (!typing) return;
    for (
      let i = book.blocks.indexOf(typing.target.block) + delta;
      i >= 0 && i < book.blocks.length;
      i += delta
    ) {
      if (canType(book.blocks[i])) return book.blocks[i];
    }
  }
  const prev = adjacent(-1);
  const next = adjacent(1);
  const editor: DirectEditor | undefined = typing && {
    typing,
    tip,
    prev: !!prev,
    next: !!next,
    append: !!append && book.canInsertAfter(typing.target.block),
    compose(active) {
      setTyping((t) => t && { ...t, composing: active });
    },
    change(d) {
      const { value, start, end } = d;
      if (value.length <= MAX_SELECTION * 2 && end <= value.length) keep(d);
      const range = start < end && value.slice(start, end).trim() ? { start, end } : undefined;
      if (
        value === typing.value &&
        range?.start === typing.range?.start &&
        range?.end === typing.range?.end
      )
        return;
      setTyping((t) => (t && t.target === d.target ? { ...t, value, range } : t));
    },
    move(delta) {
      const block = delta === 1 ? next : prev;
      if (block) start(block, block.text.length);
      else tip(delta === 1 ? '已到最后一段' : '已到第一段');
    },
    finish(action) {
      if (action === 'cancel') {
        if (typing.value !== typing.target.original && !confirm('放弃本次直写的修改？')) return;
        keep({ target: typing.target, value: typing.target.original, start: 0, end: 0 });
        setTyping(undefined);
        return;
      }
      const block = save();
      if (!block) return;
      const range = action === 'ask' ? typing.range : undefined;
      select(targetFor(block, range?.start, range?.end));
      if (action === 'append') append?.(block.id);
      if (action === 'ask') ask();
    },
  };
  return { enabled, setEnabled, editor, start: enabled ? start : undefined };
}

function plainTextSupported() {
  const probe = document.createElement('span');
  probe.setAttribute('contenteditable', 'plaintext-only');
  return probe.contentEditable === 'plaintext-only';
}
