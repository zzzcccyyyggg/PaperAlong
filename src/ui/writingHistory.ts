type Step = { value: string; start: number; end: number };

// Use an independent, bounded history for the current textarea. Native
// history may span paragraphs when the input keeps focus on navigation.
export class WritingHistory {
  private past: Step[] = [];
  private future: Step[] = [];
  private current: Step;

  constructor({ value, start, end }: Step) {
    this.current = { value, start, end };
  }
  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }

  select(area: HTMLTextAreaElement) {
    if (area.value !== this.current.value) return;
    this.current.start = area.selectionStart;
    this.current.end = area.selectionEnd;
  }

  record(area: HTMLTextAreaElement) {
    if (this.current.value !== area.value) {
      this.past.push(this.current);
      if (this.past.length > 60) this.past.shift();
      this.future = [];
      this.current = { value: area.value, start: 0, end: 0 };
    }
    this.select(area);
  }

  move(redo: boolean) {
    const next = (redo ? this.future : this.past).pop();
    if (!next) return;
    (redo ? this.past : this.future).push(this.current);
    this.current = next;
    return next;
  }
}
