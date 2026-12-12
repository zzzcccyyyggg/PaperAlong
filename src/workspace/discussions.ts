import { MAX_CLIPS, validateLibrary, type Clip, type Reference } from './references.ts';
import type { Context } from '../document/context.ts';
import { MAX_SELECTION, sameTarget, translate, type Edit, type Target } from '../document/model.ts';

export type Mode = 'revise' | 'discuss';
export type Turn = { question: string; answer: string; mode: Mode; order?: number; sources?: string[] };
export type Room = { id: number; name: string; clips: Clip[] };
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
    readonly room: Room,
    private readonly owner: Discussions,
    sample = false,
  ) {
    this.state = {
      history: [],
      input: '',
      problem: '',
      busy: false,
      mode: !target || target.block.readonly ? 'discuss' : 'revise',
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
    if (change.history) {
      change.history = change.history.map((turn) =>
        turn.order === undefined ? { ...turn, order: this.owner.nextOrder() } : turn,
      );
    }
    this.state = { ...this.state, ...change };
    this.owner.save(this);
  }
  stop() {
    this.controller?.abort();
    this.controller = undefined;
    if (this.state.busy) this.update({ busy: false });
  }
  async submit(send: typeof fetch = fetch, context?: Context, writing?: string) {
    const { history, mode, input, proposal, busy } = this.state;
    const question = input.trim(),
      target = this.target;
    if (!question || busy || (!target && mode !== 'discuss')) return;
    if (target && target.original.length > MAX_SELECTION) {
      this.update({ problem: '选文过长，请选择 6000 字以内的片段。' });
      return;
    }
    const recent = this.owner
      .timeline(this.room)
      .slice(-4)
      .map(({ turn: { question, answer } }) => ({ question, answer }));
    const order = this.owner.nextOrder();
    // Consume on send so two overlapping requests in this room cannot
    // accidentally include the same one-time attachment.
    const clips = this.room.clips;
    this.room.clips = [];
    const references = clips.map(({ source, part }) => ({
      title: source.title,
      location: part.location,
      text: part.text,
    }));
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
          text: target?.original ?? '',
          instruction: question,
          previous: writing ?? proposal,
          context,
          history: recent,
          references: references.length ? references : undefined,
        }),
      });
      const data = await res.json();
      if (abort.signal.aborted) return;
      if (!res.ok || typeof data.answer !== 'string' || !data.answer.trim())
        throw Error(data.error || '未获得有效回答。');
      const answer: string = data.answer;
      const hold = answer === target?.original;
      const sources = references.map((r) => r.title + ' · ' + r.location);
      this.update({
        history: [
          ...history,
          { question, answer, mode, order, sources: sources.length ? sources : undefined },
        ],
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
  rooms: Room[] = [{ id: nextId++, name: '论文修改', clips: [] }];
  private readonly initial = this.rooms[0];
  current = this.initial;
  library: Reference[] = [];
  private order = 0;

  get hasContent() {
    return (
      this.records.length > 0 ||
      this.library.length > 0 ||
      this.rooms.length > 1 ||
      this.current.name !== '论文修改'
    );
  }
  nextOrder() {
    return ++this.order;
  }
  timeline(room = this.current) {
    return this.entries
      .filter((entry) => entry.room === room)
      .flatMap((entry) => entry.data.history.map((turn) => ({ entry, turn })))
      .sort((a, b) => (a.turn.order ?? 0) - (b.turn.order ?? 0));
  }
  select(room: Room) {
    if (!this.rooms.includes(room) || this.current === room) return;
    this.current = room;
    this.emit();
  }
  create(name?: string) {
    let index = this.rooms.length + 1;
    while (!name && this.rooms.some((r) => r.name === '新对话 ' + index)) index++;
    const room = { id: nextId++, name: name || '新对话 ' + index, clips: [] };
    this.rooms.push(room);
    this.select(room);
    return room;
  }
  rename(room: Room, name: string) {
    if (!name.trim() || name.trim() === room.name) return;
    room.name = name.trim().slice(0, 64);
    this.emit();
  }
  removeRoom(room: Room) {
    for (const entry of this.entries.slice()) if (entry.room === room) entry.stop();
    this.entries = this.entries.filter((entry) => entry.room !== room);
    this.rooms = this.rooms.filter((r) => r !== room);
    if (!this.rooms.length) this.rooms.push({ id: nextId++, name: '论文修改', clips: [] });
    if (room === this.current) this.current = this.rooms[0];
    this.emit();
  }
  addReference(source: Reference) {
    if (this.library.some((r) => r.title === source.title))
      throw Error('已有同名文献，请先移除或更改文件名。');
    const next = [source, ...this.library];
    validateLibrary(next);
    this.library = next;
    this.emit();
  }
  removeReference(source: Reference) {
    this.library = this.library.filter((item) => item !== source);
    for (const room of this.rooms) room.clips = room.clips.filter((c) => c.source !== source);
    this.emit();
  }
  setClips(clips: Clip[]) {
    if (clips.length > MAX_CLIPS) throw Error('本次选择的文献片段过多。');
    this.current.clips = clips;
    this.emit();
  }
  save(item: Discussion) {
    const last = item.data.history.at(-1)?.order;
    if (last) this.order = Math.max(this.order, last);
    this.entries = this.entries.filter((t) => t !== item);
    this.entries.unshift(item);
    this.emit();
  }
  get records() {
    return this.entries.filter((t) => t.visible);
  }
  find(target?: Target, room = this.current) {
    return this.entries.find(
      (item) => item.room === room && (sameTarget(item.target, target) || (!item.target && !target)),
    );
  }
  open(target?: Target, sample = false, room = this.current) {
    return (
      this.find(target, room) ?? new Discussion(target, room, this, sample && room === this.initial)
    );
  }
  changed(edit: Edit, accepted = false) {
    let changed = false;
    for (const item of this.entries.slice()) {
      if (!item.target || item.target.block !== edit.before.block) continue;
      if (accepted && item.room === this.current && sameTarget(item.target, edit.before)) {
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
