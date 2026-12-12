import { currentPassage } from '../document/passage.ts';
import { MAX_SELECTION, sameTarget, targetFor, type Target } from '../document/model.ts';
import type { Discussion } from './discussions.ts';
import type { WritingDraft } from './drafts.ts';
import type { Note, Session } from './session.ts';

export type ResumeItem = { target: Target; current: boolean } & (
  | { kind: 'composition'; composition: NonNullable<Session['composition']> }
  | { kind: 'draft'; draft: WritingDraft }
  | { kind: 'proposal'; entry: Discussion }
  | { kind: 'note'; note: Note }
);

// Only offer actions that can still reach their exact passage. The same text
// or even the same paragraph ID can refer to a different manuscript revision.
export function resumeItems({ book, drafts, composition, discussions, notes, selection }: Session) {
  const items: ResumeItem[] = [];
  const live = (target: Target) =>
    target.passage
      ? currentPassage(book.blocks, target.passage)
      : book.get(target.block.id) === target.block;
  const current = (target: Target) => sameTarget(selection, target);

  if (composition?.value) {
    const block = book.blocks[composition.index];
    if (block && book.canInsertAfter(block)) {
      const target = targetFor(block);
      items.push({ kind: 'composition', composition, target, current: current(target) });
    }
  }
  for (const draft of drafts?.items ?? []) {
    const { target } = draft;
    if (!live(target) || target.block.readonly || target.original.length > MAX_SELECTION * 2) continue;
    const item: ResumeItem = { kind: 'draft', draft, target, current: current(target) };
    if (item.current) items.unshift(item);
    else items.push(item);
  }
  for (const entry of discussions.records) {
    const { target, data } = entry;
    if (!target || !live(target) || target.block.readonly || data.isExample || !data.proposal.trim())
      continue;
    items.push({ kind: 'proposal', entry, target, current: current(target) });
  }
  for (let i = notes.length - 1; i >= 0; i--) {
    const note = notes[i];
    if (live(note.target))
      items.push({ kind: 'note', note, target: note.target, current: current(note.target) });
  }
  return items;
}
