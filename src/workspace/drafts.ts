import { MAX_SELECTION, sameTarget, translate, type Edit, type Target } from '../document/model.ts';

// start/end are UTF-16 offsets in the unfinished textarea value, independent
// of the manuscript range represented by target.
export type WritingDraft = { target: Target; value: string; start: number; end: number };

function checked({ target, value, start, end }: WritingDraft): WritingDraft {
  // A draft may be empty, span lines, or be missing protected markers.
  // Candidate checks run only when the author applies an edit.
  if (
    typeof value !== 'string' ||
    value.length > MAX_SELECTION * 2 ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    start > end ||
    end > value.length
  )
    throw Error('草稿超过 12000 字或光标位置无效。');
  return { target, value, start, end };
}

export class WritingDrafts {
  private entries: WritingDraft[];
  private version = 0;

  constructor(entries: WritingDraft[] = []) {
    this.entries = entries.map(checked);
  }
  get items(): readonly WritingDraft[] {
    return this.entries;
  }
  get revision() {
    return this.version;
  }
  find(target: Target) {
    return this.entries.find((d) => sameTarget(d.target, target));
  }
  save(draft: WritingDraft) {
    const next = checked(draft);
    if (next.target.block.readonly) throw Error(next.target.block.readonly);
    const previous = this.find(next.target);
    if (
      previous &&
      previous.value === next.value &&
      previous.start === next.start &&
      previous.end === next.end
    )
      return;
    this.entries = [next, ...this.entries.filter((d) => d !== previous)];
    this.version++;
  }
  remove(target: Target) {
    const previous = this.find(target);
    if (!previous) return;
    this.entries = this.entries.filter((d) => d !== previous);
    this.version++;
  }
  changed(edit: Edit) {
    const before = edit.before.block;
    if (!this.entries.some((d) => d.target.block === before)) return;
    this.entries = this.entries.map((d) => {
      if (d.target.block !== before) return d;
      const target = translate(d.target, edit);
      if (target.block !== before) return { ...d, target };
      // An overlapping edit retires this draft permanently. Even undoing
      // the edit must not reconnect it by restoring the old block identity.
      return { ...d, target: { ...target, block: { ...before, readonly: '原句已变。' } } };
    });
    this.version++;
  }
}
