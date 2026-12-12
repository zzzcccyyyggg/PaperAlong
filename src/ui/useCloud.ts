import { sessionRestored } from '../workspace/identity';
import { useLayoutEffect, useRef, useState } from 'react';
import {
  CloudError,
  listProjects,
  updateProject,
  type Binding,
  type Project,
  type User,
} from '../workspace/projects';
import { saveSession, type Session } from '../workspace/session';

export type SyncPhase = 'clean' | 'pending' | 'saving' | 'failed' | 'changed' | 'conflict';
export const labels: Record<SyncPhase, string> = {
  clean: '已同步',
  pending: '待同步',
  saving: '同步中',
  failed: '未能同步',
  changed: '云端有更新',
  conflict: '版本冲突',
};
type State = { phase: SyncPhase; message?: string; status?: number };

// One queue per mounted manuscript. New keystrokes must not be acknowledged
// by the response to an older save, or race it with a stale revision.
export class SyncQueue {
  state: State = { phase: 'clean' };
  dirty = false;
  active = true;
  private get locked() {
    return typeof document !== 'undefined' && !!document.body.dataset.sessionLocked;
  }
  private timer?: ReturnType<typeof setTimeout>;
  private flight?: Promise<void>;
  private firstChange = 0;
  constructor(
    public binding: Binding,
    private capture: () => Session,
    private notify: (user?: User) => void,
  ) {}
  private report(state: State, user?: User) {
    this.state = state;
    if (this.active) this.notify(user);
  }
  private cancel() {
    clearTimeout(this.timer);
    this.firstChange = 0;
  }
  stop() {
    this.active = false;
    this.cancel();
  }
  change = () => {
    if (!this.active) return;
    this.dirty = true;
    if (this.state.phase === 'changed' || this.state.phase === 'conflict') {
      this.report({ ...this.state, phase: 'conflict' });
      return;
    }
    if (this.state.phase === 'failed' && (this.state.status === 401 || this.state.status === 404))
      return;
    if (this.state.phase !== 'pending') this.report({ phase: 'pending' });
    clearTimeout(this.timer);
    this.firstChange ||= Date.now();
    this.timer = setTimeout(
      () => this.background(),
      Math.min(1450, Math.max(0, this.firstChange + 12000 - Date.now())),
    );
  };
  background = () => {
    if (this.dirty && this.active && !this.locked) void this.flush().catch(() => {});
  };
  async flush(checkpoint = false): Promise<void> {
    while (this.flight) await this.flight;
    if (!this.active || (!this.dirty && !checkpoint)) return;
    if (['changed', 'conflict'].includes(this.state.phase))
      throw new CloudError(this.state.message!, 409);
    this.cancel();
    this.dirty = false;
    this.report({ phase: 'saving' });
    this.flight = this.write(checkpoint).finally(() => {
      this.flight = undefined;
    });
    await this.flight;
    if (this.dirty && !this.locked) await this.flush();
  }
  private async write(checkpoint: boolean) {
    try {
      const session = this.capture();
      const bytes = saveSession(session);
      const { project, user } = await updateProject(this.binding, bytes, checkpoint, session);
      this.binding = { ...this.binding, project, bytes };
      this.report({ phase: this.dirty ? 'pending' : 'clean' }, user);
    } catch (e) {
      this.dirty = true;
      const status = e instanceof CloudError ? e.status : undefined;
      this.report({
        phase: status === 409 ? 'conflict' : 'failed',
        status,
        message: e instanceof Error ? e.message : '保存失败，请下载私人工作稿。',
      });
      throw e;
    }
  }
  get unsaved() {
    return this.dirty || !!this.flight;
  }
  get project() {
    return this.binding.project;
  }
  renamed(project: Project) {
    this.binding = { ...this.binding, project };
    this.report({ phase: 'clean' });
  }
  check = async () => {
    if (this.locked || !this.active || this.unsaved || document.hidden || this.state.phase !== 'clean')
      return;
    const { owner, project } = this.binding;
    try {
      const { projects } = await listProjects(owner);
      if (this.unsaved || !this.active || this.project !== project) return;
      const latest = projects.find((p) => p.id === project.id);
      if (latest?.revision !== project.revision) {
        this.report({
          phase: 'changed',
          message: latest ? '另一台设备已更新此项目。' : '该云端项目已删除，可以把当前稿另存为新项目。',
        });
      }
    } catch {
      // A transient connection failure when idle doesn't invalidate the last save.
    }
  };
}

export function useCloud(
  initial: Binding | undefined,
  capture: () => Session,
  refresh: (user: User) => void,
) {
  const latest = useRef({ capture, refresh });
  const [, redraw] = useState(0);
  const [queue] = useState(
    () =>
      initial &&
      new SyncQueue(
        initial,
        () => latest.current.capture(),
        (user) => {
          if (user) latest.current.refresh(user);
          redraw((n) => n + 1);
        },
      ),
  );
  useLayoutEffect(() => {
    latest.current = { capture, refresh };
  });
  useLayoutEffect(() => {
    if (!queue) return;
    queue.active = true;
    const visibility = () => {
      if (document.hidden) queue.background();
      else void queue.check();
    };
    const interval = window.setInterval(queue.check, 45000);
    window.addEventListener(sessionRestored, queue.background);
    window.addEventListener('online', queue.background);
    window.addEventListener('pagehide', queue.background);
    window.addEventListener('focus', queue.check);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      queue.stop();
      clearInterval(interval);
      window.removeEventListener(sessionRestored, queue.background);
      window.removeEventListener('online', queue.background);
      window.removeEventListener('pagehide', queue.background);
      window.removeEventListener('focus', queue.check);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [queue]);
  return queue;
}
