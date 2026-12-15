import { useEffect, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Check, CloudUpload, History, Save } from 'lucide-react';
import { Home, type Focus } from './Home';
import { useSite } from './Site';
import { Dialog, download } from './shared';
import { labels, type SyncQueue } from './useCloud';
import {
  CloudError,
  account as getAccount,
  projectSummary,
  signIn,
  signOut,
  listProjects,
  listVersions,
  createProject,
  deleteProject,
  getProject,
  renameProject,
  updateProject,
  type Account,
  type Project,
  type Version,
  type Binding,
} from '../workspace/projects';
import { type Session } from '../workspace/session';

export type OpenDocument = (session: Session, binding?: Binding, fresh?: boolean, focus?: Focus) => void;
type Props = {
  account: Account;
  setAccount: (account: Account) => void;
  queue?: SyncQueue;
  capture?: () => Session;
  currentSession?: Session;
  sample: () => void;
  resume?: (focus: Focus) => void;
  prepare: () => Promise<boolean>;
  open: OpenDocument;
  local: () => void;
  create: () => void;
  reset: () => void;
  close: () => void;
};
const when = (ms: number) =>
  new Date(ms).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
const amount = (bytes: number) =>
  bytes < 1024 * 1024 ? Math.ceil(bytes / 1024) + ' KB' : +(bytes / 1048576).toFixed(1) + ' MB';
const message = (e: unknown) => (e instanceof Error ? e.message : '操作失败，请重试。');

export function Projects({
  account,
  setAccount,
  queue,
  capture,
  currentSession,
  sample,
  resume,
  open,
  prepare,
  local,
  create,
  reset,
  close,
}: Props) {
  const { hosted } = useSite();
  const user = account.user;
  const [register, setRegister] = useState(false);
  const [login, setLogin] = useState(
    (!hosted && queue?.state.status === 401) || (!!account.enabled && !user && !!currentSession),
  );
  const [awaitingLogin, setAwaitingLogin] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [versions, setVersions] = useState<Version[]>();
  const [preview, setPreview] = useState<
    Awaited<ReturnType<typeof getProject>> & { version: Version }
  >();
  const [form, setForm] = useState<{ project?: Project; name: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = queue?.project;
  const owner = user?.username ?? '';
  const cloud = projects.find((p) => p.id === active?.id);
  const conflict =
    queue &&
    (queue.state.phase === 'conflict' ||
      queue.state.phase === 'changed' ||
      !!(cloud && cloud.revision > queue.project.revision && queue.state.phase !== 'failed'));
  const title = versions
    ? '历史版本'
    : form
      ? form.project
        ? '重命名项目'
        : '保存到新项目'
      : login
        ? register
          ? '创建账号'
          : '登录项目空间'
        : '我的项目';
  function handleError(e: unknown) {
    if (!hosted && e instanceof CloudError && e.status === 401 && user) {
      setLogin(true);
      setVersions(undefined);
      setForm(undefined);
      setPreview(undefined);
      setProjects([]);
      if (!queue) setAccount({ ...account, user: null });
    }
    setError(message(e));
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      handleError(e);
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    const result = await listProjects(owner);
    await queue?.observe(result.projects.find((p) => p.id === queue.project.id));
    setProjects(result.projects);
    setAccount({ ...account, user: result.user });
  }
  // Sign in separately so the local manuscript stays open. A returning tab
  // is only a hint; the server must confirm the session before we use it.
  async function finishLogin() {
    const next = await getAccount();
    if (!next.user) throw Error('还未检测到登录。请完成平台登录后再试。');
    setAccount(next);
    setLogin(false);
    setAwaitingLogin(false);
  }
  useEffect(() => {
    if (!hosted || !login || user || !awaitingLogin || busy) return;
    const resumeLogin = () => void run(finishLogin);
    window.addEventListener('focus', resumeLogin);
    return () => window.removeEventListener('focus', resumeLogin);
  }, [hosted, login, user, awaitingLogin, busy]);
  useEffect(() => {
    if (!owner || login) return;
    let stale = false;
    setBusy(true);
    void listProjects(owner)
      .then(async (result) => {
        if (stale) return;
        await queue?.observe(result.projects.find((p) => p.id === queue.project.id));
        if (stale) return;
        setProjects(result.projects);
        setAccount({ ...account, user: result.user });
      })
      .catch((e) => {
        if (stale) return;
        handleError(e);
        setBusy(false);
      })
      .finally(() => {
        if (!stale) setBusy(false);
      });
    return () => {
      stale = true;
    };
  }, [owner, login]);

  function back() {
    setError('');
    if (preview) setPreview(undefined);
    else {
      setForm(undefined);
      setVersions(undefined);
    }
  }
  async function showHistory(pin = false) {
    if (!queue) return;
    await queue.flush(pin);
    setVersions(await listVersions(owner, queue.project));
  }
  async function enter(p: Project, replace = false, focus?: Focus) {
    if (capture?.().discussions.records.some((r) => r.data.busy))
      throw Error('请先等待助手完成回答或停止生成。');
    if (replace) {
      if (queue?.unsaved && !confirm('放弃本机未同步的内容并载入云端版本？建议先另存副本。')) return;
    } else if (!(await prepare())) return;
    const updated = (await listProjects(owner)).projects.find((item) => item.id === p.id);
    if (!updated) throw Error('项目已删除，请刷新列表。');
    const { session, binding } = await getProject(owner, updated);
    open(session, binding, false, focus);
  }
  function saveAs() {
    if (!capture) return;
    const name = active ? active.name + ' 副本' : capture().book.file.name.replace(/\.[^.]+$/, '');
    setForm({ name: name.slice(0, 100) });
  }
  const current = currentSession
    ? {
        name: active?.name ?? currentSession.book.file.name.replace(/\.[^.]+$/, ''),
        project: active,
        summary: projectSummary(currentSession),
        status: queue
          ? labels[queue.state.phase]
          : currentSession.book.file.format === 'tex'
            ? 'LaTeX'
            : 'Word',
        problem: queue?.state.message || (conflict ? '云端版本已变化。' : undefined),
      }
    : undefined;
  const home = (
    <Home
      account={account}
      projects={projects}
      current={current}
      busy={busy}
      error={login || form || versions ? '' : error}
      back={close}
      resume={(focus) => resume?.(focus)}
      form={(register) => {
        setRegister(register);
        setError('');
        setLogin(true);
      }}
      logout={() =>
        void run(async () => {
          if ((queue || (hosted && currentSession)) && !(await prepare())) return;
          await signOut(owner);
          setProjects([]);
          setAccount({ ...account, user: null });
          if (queue || hosted) reset();
          else if (currentSession) close();
        })
      }
      local={local}
      create={create}
      sample={sample}
      enter={(project, focus) => void run(() => enter(project, false, focus))}
      refresh={() => void run(refresh)}
      rename={(project) => {
        setError('');
        setForm({ project, name: project.name });
      }}
      remove={(project) =>
        void run(async () => {
          if (!confirm('永久删除项目「' + project.name + '」及其全部历史版本？此操作不可撤销。')) return;
          await deleteProject(owner, project);
          if (project.id === active?.id) reset();
          else await refresh();
        })
      }
      canRemove={
        !queue?.unsaved && !conflict && !currentSession?.discussions.records.some((r) => r.data.busy)
      }
      canRename={!conflict}
    >
      {queue ? (
        conflict ? (
          <>
            {cloud && <button onClick={() => void run(() => enter(cloud, true))}>载入云端版本</button>}
            <button className="outline-btn" onClick={saveAs}>
              另存为新项目
            </button>
          </>
        ) : (
          <>
            <button
              onClick={() =>
                void run(async () => {
                  await queue.flush();
                  await refresh();
                })
              }
            >
              <CloudUpload />
              {queue.state.phase === 'failed' ? '重试同步' : '立即同步'}
            </button>
            <button onClick={() => void run(() => showHistory())}>
              <History />
              历史版本
            </button>
            {queue.state.phase === 'failed' && <button onClick={saveAs}>另存为新项目</button>}
          </>
        )
      ) : user && capture ? (
        <button className="outline-btn" onClick={saveAs}>
          <CloudUpload />
          保存到云端
        </button>
      ) : null}
    </Home>
  );
  if (!login && !form && !versions) return home;
  return (
    <>
      {home}
      <Dialog
        title={title}
        close={() => {
          if (busy) return;
          if (form || preview) {
            back();
            return;
          }
          if (login && !queue) {
            setLogin(false);
            setAwaitingLogin(false);
            setError('');
            if (!currentSession || hosted) return;
          }
          close();
        }}
      >
        <div className="projects">
          {error && (
            <div role="alert" className="project-warning">
              {error}
            </div>
          )}
          <fieldset disabled={busy}>
            {(login || !user) && hosted ? (
              <>
                <p className="hint">
                  在新标签页登录平台账号，再回到这里将文稿保存到云端。当前文稿会保留在本机。
                </p>
                <div className="project-buttons">
                  {awaitingLogin && <button onClick={() => void run(finishLogin)}>我已登录</button>}
                  <a
                    className="site-login main-btn"
                    href="/api/auth/start"
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setAwaitingLogin(true)}
                  >
                    使用平台账号登录
                    <ArrowUpRight />
                  </a>
                </div>
              </>
            ) : login || !user ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const values = new FormData(e.currentTarget);
                  void run(async () => {
                    const next = await signIn(
                      String(values.get('username')).trim(),
                      String(values.get('password')),
                      register ? String(values.get('invite')) : undefined,
                    );
                    if (queue && next.user?.username !== queue.binding.owner)
                      throw Error('请用原账号登录，或下载工作稿后刷新页面切换账号。');
                    setAccount(next);
                    setLogin(false);
                    setRegister(false);
                    if (queue?.dirty) await queue.flush();
                  });
                }}
              >
                <p className="hint">
                  {queue
                    ? '请重新登录原账号以继续同步。'
                    : '在手机和电脑上登录同一个账号，继续编辑你的项目。本地打开的论文须手动保存到云端。'}
                </p>
                <label>
                  用户名
                  <input
                    name="username"
                    autoComplete="username"
                    minLength={2}
                    maxLength={40}
                    required
                    placeholder="2 至 40 个字符"
                    defaultValue={queue?.binding.owner}
                    readOnly={!!queue}
                  />
                </label>
                <label>
                  密码
                  <input
                    name="password"
                    type="password"
                    autoComplete={register ? 'new-password' : 'current-password'}
                    minLength={10}
                    maxLength={128}
                    required
                    placeholder="至少 10 个字符"
                  />
                </label>
                {register && (
                  <label>
                    邀请码
                    <input
                      name="invite"
                      type="password"
                      autoComplete="off"
                      maxLength={256}
                      required
                      placeholder="向服务管理员获取"
                    />
                  </label>
                )}
                <div className="project-buttons">
                  {account.registration && !queue && (
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        setRegister(!register);
                      }}
                    >
                      {register ? '已有账号' : '注册账号'}
                    </button>
                  )}
                  <button type="submit" className="main-btn">
                    {register ? '创建账号' : '登录'}
                  </button>
                </div>
              </form>
            ) : form ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(async () => {
                    if (form.project) {
                      const current = queue && form.project.id === queue.project.id;
                      if (current) await queue.flush();
                      const result = await renameProject(
                        owner,
                        current ? queue.project : form.project,
                        form.name.trim(),
                      );
                      if (current) queue.renamed(result.project);
                      setForm(undefined);
                      await refresh();
                    } else {
                      if (capture?.().discussions.records.some((r) => r.data.busy))
                        throw Error('请先等待助手完成回答或停止生成。');
                      if (queue?.state.phase === 'saving') await queue.flush();
                      if (!capture) return;
                      const result = await createProject(owner, form.name.trim(), capture());
                      setAccount({ ...account, user: result.user });
                      open(result.session, result.binding);
                    }
                  });
                }}
              >
                <label>
                  项目名称
                  <input
                    autoFocus
                    value={form.name}
                    required
                    maxLength={100}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                  />
                </label>
                {!form.project && (
                  <p className="hint">
                    原稿、改动、草稿、对话、笔记和文献提取的文字将保存在此服务器，后续变更自动同步。服务管理员可访问这些数据。
                  </p>
                )}
                <div className="project-buttons">
                  <button type="button" onClick={back}>
                    返回
                  </button>
                  <button type="submit" disabled={!form.name.trim()} className="main-btn">
                    <Check />
                    {form.project ? '确认改名' : '确认保存'}
                  </button>
                </div>
              </form>
            ) : versions && queue ? (
              <>
                <div className="project-row">
                  <button onClick={back}>
                    <ArrowLeft />
                    返回
                  </button>
                  {!preview && (
                    <button onClick={() => void run(() => showHistory(true))}>
                      <Save />
                      保存版本
                    </button>
                  )}
                </div>
                {preview ? (
                  <div>
                    <h3>
                      版本 {preview.version.revision} · {when(preview.version.updated)}
                    </h3>
                    <p className="hint">
                      {preview.session.book.blocks.length} 段 ·{' '}
                      {preview.session.drafts?.items.length ?? 0} 份草稿 ·{' '}
                      {preview.session.discussions.library.length} 份文献
                    </p>
                    <div className="project-excerpt">
                      {preview.session.book.blocks.slice(0, 8).map((b) => (
                        <p key={b.id}>{b.text.slice(0, 400)}</p>
                      ))}
                    </div>
                    <div className="project-buttons">
                      <button
                        onClick={() =>
                          download(
                            Uint8Array.from(preview.binding.bytes).buffer,
                            '版本' + preview.version.revision + '.paperalong',
                          )
                        }
                      >
                        下载工作稿
                      </button>
                      <button
                        className="main-btn"
                        onClick={() =>
                          void run(async () => {
                            if (!confirm('恢复到此版本？当前稿将保存在历史版本中。')) return;
                            if (!(await prepare())) return;
                            const { project, user } = await updateProject(
                              queue.binding,
                              preview.binding.bytes,
                              true,
                              projectSummary(preview.session),
                            );
                            setAccount({ ...account, user });
                            open(preview.session, { ...preview.binding, project });
                          })
                        }
                      >
                        恢复此版本
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <p className="hint">
                      自动保留近期改动和阶段版本，也可以随时手动保存。历史版本最多保留 20
                      份，计入空间用量。
                    </p>
                    {versions.map((v) => (
                      <div className="project-row version-row" key={v.revision}>
                        <div>
                          <strong>版本 {v.revision}</strong>
                          <small>
                            {when(v.updated)} ·{' '}
                            {v.summary
                              ? v.summary.words.toLocaleString('zh-CN') +
                                ' 字 · ' +
                                v.summary.drafts +
                                ' 份草稿'
                              : amount(v.size)}
                          </small>
                        </div>
                        {v.revision === queue.project.revision ? (
                          <span className="project-now">当前</span>
                        ) : (
                          <button
                            onClick={() =>
                              void run(async () =>
                                setPreview({
                                  ...(await getProject(owner, queue.project, v)),
                                  version: v,
                                }),
                              )
                            }
                          >
                            查看版本 {v.revision}
                          </button>
                        )}
                      </div>
                    ))}
                  </>
                )}
              </>
            ) : null}
          </fieldset>
          {busy && (
            <div className="project-busy" role="status">
              正在处理…
            </div>
          )}
        </div>
      </Dialog>
    </>
  );
}
