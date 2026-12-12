import type { Context } from '../document/context.ts';
import { MAX_SELECTION, sameTarget, translate, type Edit, type Target } from '../document/model.ts';

export type Mode = 'revise' | 'discuss';
export type Turn = { question: string; answer: string; mode: Mode };
type State = {
  history: Turn[];
  proposal: string;
  isExample: boolean;
  input: string;
  problem: string;
  mode: Mode;
  busy: boolean;
};

const example = '树冠覆盖率较高的街道上，行人报告的热舒适度更高。';

// A request belongs to the passage that started it. The visible assistant
// can switch to another conversation without redirecting a pending response.
let nextId = 1;
export class Discussion {
  readonly id = nextId++;
  private controller?: AbortController;
  private state: State;

  constructor(
    public target: Target | undefined,
    private readonly notify: (entry: Discussion) => void,
    sample = false,
  ) {
    this.state = {
      history: [],
      input: '',
      problem: '',
      busy: false,
      mode: target?.block.readonly ? 'discuss' : 'revise',
      proposal: sample ? example : '',
      isExample: sample,
    };
  }
  get data() {
    return this.state;
  }
  get pending() {
    return !!(this.state.input || this.state.busy || (this.state.proposal && !this.state.isExample));
  }
  get visible() {
    return this.pending || this.state.history.length > 0;
  }
  update(change: Partial<State>) {
    this.state = { ...this.state, ...change };
    this.notify(this);
  }
  stop() {
    this.controller?.abort();
    this.controller = undefined;
    if (this.state.busy) this.update({ busy: false });
  }
  async submit(send: typeof fetch = fetch, context?: Context) {
    const { history, mode, input, proposal, busy } = this.state;
    const question = input.trim(),
      target = this.target;
    if (!target || !question || busy) return;
    if (target.original.length > MAX_SELECTION) {
      this.update({ problem: '选文过长，请选择 6000 字以内的片段。' });
      return;
    }
    const abort = new AbortController();
    this.controller = abort;
    this.update({ busy: true, problem: '' });
    try {
      const res = await send('/api/assist', {
        method: 'POST',
        signal: abort.signal,
        headers: { 'Content-Type': 'application/json', 'X-PaperAlong': '1' },
        body: JSON.stringify({
          mode,
          text: target.original,
          instruction: question,
          previous: proposal,
          context,
          history: history.slice(-4).map(({ question, answer }) => ({ question, answer })),
        }),
      });
      const data = await res.json();
      if (abort.signal.aborted) return;
      if (!res.ok || typeof data.answer !== 'string' || !data.answer.trim())
        throw Error(data.error || '未获得有效回答。');
      const answer: string = data.answer;
      const hold = answer === target.original;
      this.update({
        history: [...history, { question, answer, mode }],
        input: '',
        ...(mode === 'revise'
          ? {
              proposal: hold ? '' : answer,
              isExample: false,
              problem: hold ? '模型建议保留原文，可以继续提出修改要求。' : '',
            }
          : {}),
      });
    } catch (e) {
      if (!abort.signal.aborted)
        this.update({ problem: e instanceof Error ? e.message : '请求失败，请重试。' });
    } finally {
      if (this.controller === abort) {
        this.controller = undefined;
        this.update({ busy: false });
      }
    }
  }
}

export class Discussions {
  private entries: Discussion[] = [];
  private listeners = new Set<() => void>();
  private version = 0;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  revision = () => this.version;
  private emit = () => {
    this.version++;
    this.listeners.forEach((fn) => fn());
  };
  private save = (item: Discussion) => {
    this.entries = this.entries.filter((t) => t !== item);
    if (item.target) this.entries.unshift(item);
    this.emit();
  };
  get records() {
    return this.entries.filter((t) => t.visible);
  }
  find(target?: Target) {
    return this.entries.find((item) => sameTarget(item.target, target));
  }
  open(target?: Target, sample = false) {
    return this.find(target) ?? new Discussion(target, this.save, sample);
  }
  remove(item: Discussion) {
    item.stop();
    this.entries = this.entries.filter((t) => t !== item);
    this.emit();
  }
  changed(edit: Edit, accepted = false) {
    let changed = false;
    for (const item of this.entries.slice()) {
      if (!item.target || item.target.block !== edit.before.block) continue;
      if (accepted && sameTarget(item.target, edit.before)) {
        item.target = edit.after;
        item.update({ proposal: '', isExample: false, problem: '' });
        continue;
      }
      changed = changed || item.visible;
      item.target = translate(item.target, edit);
      if (item.target.block === edit.before.block) item.stop();
    }
    if (changed) this.emit();
  }
  dispose() {
    this.entries.slice().forEach((item) => item.stop());
    this.entries = [];
  }
}
