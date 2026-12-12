import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  Cloud,
  FilePenLine,
  FilePlus2,
  FolderOpen,
  HardDrive,
  LogOut,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import type { Account, Project, ProjectSummary } from '../workspace/projects';
import { SiteLinks, SiteMark, useSite } from './Site';
import { Welcome } from './Welcome';
import './home.css';

export type Focus = 'draft' | 'proposal';
type Current = {
  name: string;
  summary: ProjectSummary;
  project?: Project;
  status: string;
  problem?: string;
};
type Props = {
  account: Account;
  projects: Project[];
  current?: Current;
  busy: boolean;
  error: string;
  back: () => void;
  resume: (focus: Focus) => void;
  form: (register: boolean) => void;
  logout: () => void;
  sample: () => void;
  local: () => void;
  create: () => void;
  enter: (project: Project, focus?: Focus) => void;
  rename: (project: Project) => void;
  remove: (project: Project) => void;
  refresh: () => void;
  canRemove: boolean;
  canRename: boolean;
  children: ReactNode;
};

function amount(bytes: number) {
  return bytes < 1048576 ? Math.ceil(bytes / 1024) + ' KB' : +(bytes / 1048576).toFixed(1) + ' MB';
}
function when(ms: number) {
  const date = new Date(ms),
    today = new Date();
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const diff = day(today) - day(date);
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (!diff) return '今天 ' + time;
  if (diff === 86400000) return '昨天 ' + time;
  return date.toLocaleDateString('zh-CN', {
    year: today.getFullYear() === date.getFullYear() ? undefined : 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function Metadata({ summary, backup }: { summary?: ProjectSummary; backup: string }) {
  if (!summary) return <span>{backup}</span>;
  return (
    <>
      <span>{summary.format === 'docx' ? 'Word' : 'LaTeX'}</span>
      <span>{summary.words.toLocaleString('zh-CN')} 字</span>
      <span>{summary.references} 份文献</span>
      <span>{summary.notes} 条笔记</span>
    </>
  );
}

// Keep the working manuscript mounted underneath the full-screen project view.
// Native modality excludes its controls and shortcuts from the active page.
function Overlay({ children, back, busy }: { children: ReactNode; back: () => void; busy: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      className="home-overlay"
      aria-label="项目首页"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) back();
      }}
    >
      {children}
    </dialog>,
    document.body,
  );
}

export function Home({
  account,
  projects,
  current,
  busy,
  error,
  back,
  resume,
  form,
  logout,
  local,
  create,
  sample,
  enter,
  rename,
  remove,
  refresh,
  canRemove,
  canRename,
  children,
}: Props) {
  const site = useSite();
  const user = account.user;
  const displayName = user?.displayName?.trim() || (site.hosted ? '我的账号' : (user?.username ?? ''));
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | Focus>('all');
  const [sort, setSort] = useState('time');
  const [limit, setLimit] = useState(30);
  const lead = current?.project ?? (!current ? projects[0] : undefined);
  const summary = current?.summary ?? lead?.summary;
  const title = current?.name ?? lead?.name;
  const found = projects.filter((p) => {
    if (!p.name.toLowerCase().includes(query.toLowerCase().trim())) return false;
    const info = current?.project?.id === p.id ? current.summary : p.summary;
    return filter === 'all' || (filter === 'draft' ? info?.drafts : info?.pending);
  });
  if (sort === 'name') found.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
  if (sort === 'length') found.sort((a, b) => (b.summary?.words ?? -1) - (a.summary?.words ?? -1));
  function go(focus?: Focus) {
    if (current) {
      if (focus) resume(focus);
      else back();
    } else if (lead) enter(lead, focus);
  }
  // An existing library should never flash the introduction while its list loads.
  const welcome =
    account.enabled && !current && (!user || (user.used === 0 && !projects.length && !error));
  const content = (
    <section
      className={welcome ? 'project-home home-welcome' : 'project-home'}
      aria-label="论文项目"
      aria-busy={busy}
    >
      <fieldset disabled={busy}>
        <header className="home-top">
          <div>
            {current && (
              <button onClick={back} aria-label="返回文稿" title="返回文稿">
                <ArrowLeft />
              </button>
            )}
            <div className="home-logo">
              <SiteMark width={36} />
            </div>
            {welcome && !user && (
              <nav className="welcome-nav" aria-label="页面导航">
                <a href="#features">功能介绍</a>
                <a href="#help">常见问题</a>
              </nav>
            )}
            <SiteLinks />
            {user ? (
              <div className="home-account">
                <div className="home-space">
                  <span>
                    {amount(user.used)} / {amount(user.quota)}
                  </span>
                  <progress aria-label="已使用空间" value={user.used} max={user.quota} />
                </div>
                <span className="home-avatar" aria-hidden="true">
                  {Array.from(displayName)[0]?.toUpperCase()}
                </span>
                <strong title={displayName}>{displayName}</strong>
                <button onClick={logout} aria-label="退出登录" title="退出登录">
                  <LogOut />
                </button>
              </div>
            ) : site.hosted && !current ? (
              <div className="home-sign">
                <a className="site-login main-btn" href="/api/auth/start">
                  登录
                  <ArrowUpRight />
                </a>
              </div>
            ) : account.enabled ? (
              <div className="home-sign">
                {!site.hosted && account.registration && (
                  <button onClick={() => form(true)}>注册账号</button>
                )}
                <button className="outline-btn" onClick={() => form(false)}>
                  登录
                </button>
              </div>
            ) : (
              <div className="home-offline">
                <HardDrive />
                本机模式
              </div>
            )}
          </div>
        </header>
        {welcome ? (
          <Welcome error={error} create={create} local={local} sample={sample}>
            {user && (
              <button onClick={refresh} aria-label="刷新项目列表" title="刷新项目列表">
                <RefreshCw />
                刷新项目
              </button>
            )}
          </Welcome>
        ) : (
          <div className="home-main">
            <div className="home-heading">
              <h1>{user ? '我的论文' : '论文工作台'}</h1>
              <div className="home-actions">
                <button className="main-btn" onClick={local}>
                  <FolderOpen />
                  导入论文
                </button>
                <button className="outline-btn" onClick={create}>
                  <FilePlus2 />
                  新建论文
                </button>
              </div>
            </div>
            {error && (
              <div className="project-warning" role="alert">
                {error}
              </div>
            )}
            {title ? (
              <section className="home-feature">
                <div className="home-lead">
                  <div className="home-caption">
                    {lead ? <Cloud /> : <HardDrive />}
                    {current ? (lead ? '当前项目' : '本机文稿') : '最近编辑'}
                    <span>{current?.status ?? (lead && when(lead.updated))}</span>
                  </div>
                  <h2 title={title}>{title}</h2>
                  <div className="home-meta">
                    <Metadata summary={summary} backup={lead ? amount(lead.size) : ''} />
                  </div>
                  <div className="home-feature-actions">
                    <button onClick={() => go()} className="home-primary">
                      {current ? '回到文稿' : '继续编辑'}
                      <ArrowUpRight />
                    </button>
                    {!!summary?.drafts && (
                      <button onClick={() => go('draft')}>
                        续写草稿 <b>{summary.drafts}</b>
                      </button>
                    )}
                    {!!summary?.pending && (
                      <button onClick={() => go('proposal')}>
                        待确认 <b>{summary.pending}</b>
                      </button>
                    )}
                  </div>
                </div>
                <Folio />
              </section>
            ) : (
              <section className="home-feature home-first">
                <div className="home-lead">
                  <div className="home-caption">
                    <BookOpen />
                    {user ? '项目空间' : account.enabled ? '跨设备写作' : '本机写作'}
                  </div>
                  <h2>从第一段开始</h2>
                  <p>
                    {account.enabled && !user
                      ? '登录后在手机和电脑上接着写。也可以直接打开本机的 Word 或 LaTeX 文稿。'
                      : '新建一篇 Word 或 LaTeX 论文，或从已有文稿开始，和 AI 一起逐段修改。'}
                  </p>
                  <div className="home-feature-actions">
                    <button className="home-primary" onClick={sample}>
                      试读示例稿
                      <ArrowUpRight />
                    </button>
                  </div>
                </div>
                <Folio />
              </section>
            )}
            {current && (
              <section className="current-tools">
                <div>
                  {current.problem ? (
                    <p role="alert">{current.problem} 本机内容已保留。</p>
                  ) : current.project ? (
                    <span>
                      当前版本 {current.project.revision} · {when(current.project.updated)}
                    </span>
                  ) : (
                    <span>本机文稿离开前请保存私人工作稿。</span>
                  )}
                </div>
                <div>{children}</div>
              </section>
            )}
            {user && (
              <section className="home-library">
                <div className="home-filters">
                  <div className="home-tabs" role="group" aria-label="筛选项目">
                    {(
                      [
                        ['all', '全部项目'],
                        ['draft', '有草稿'],
                        ['proposal', '待确认'],
                      ] as const
                    ).map(([key, name]) => (
                      <button
                        key={key}
                        aria-pressed={filter === key}
                        onClick={() => {
                          setFilter(key);
                          setLimit(30);
                        }}
                      >
                        {name}
                        {key === 'all' && <b>{projects.length}</b>}
                      </button>
                    ))}
                  </div>
                  <div className="home-query">
                    <div className="search-input">
                      <Search />
                      <input
                        type="search"
                        aria-label="搜索项目"
                        value={query}
                        placeholder="搜索项目"
                        onChange={(e) => {
                          setQuery(e.target.value);
                          setLimit(30);
                        }}
                      />
                      {!!query && (
                        <button aria-label="清空搜索" onClick={() => setQuery('')}>
                          <X />
                        </button>
                      )}
                    </div>
                    <label>
                      <select
                        value={sort}
                        aria-label="项目排序"
                        onChange={(e) => setSort(e.target.value)}
                      >
                        <option value="time">最近更新</option>
                        <option value="name">按名称</option>
                        <option value="length">按字数</option>
                      </select>
                      <ChevronDown />
                    </label>
                    <button onClick={refresh} aria-label="刷新项目列表" title="刷新项目列表">
                      <RefreshCw />
                    </button>
                  </div>
                </div>
                <div className="home-list">
                  {found.slice(0, limit).map((p) => {
                    const active = p.id === current?.project?.id;
                    const item = active ? current!.project! : p;
                    const meta = active ? current!.summary : p.summary;
                    return (
                      <div className="home-item" key={p.id}>
                        <button
                          className="project-open"
                          title={item.name}
                          onClick={() => (active ? back() : enter(p))}
                        >
                          <span className={'home-format ' + (meta?.format ?? '')} aria-hidden>
                            {meta ? meta.format === 'tex' ? 'T' : 'W' : <FilePenLine />}
                          </span>
                          <div>
                            <strong>{item.name}</strong>
                            <div className="home-meta">
                              <Metadata summary={meta} backup={amount(item.size)} />
                            </div>
                          </div>
                        </button>
                        <div className="home-indicators">
                          {active && <span>当前</span>}
                          {!!meta?.drafts && (
                            <button onClick={() => (active ? resume('draft') : enter(p, 'draft'))}>
                              草稿 {meta.drafts}
                            </button>
                          )}
                          {!!meta?.pending && (
                            <button
                              data-pending
                              onClick={() => (active ? resume('proposal') : enter(p, 'proposal'))}
                            >
                              待确认 {meta.pending}
                            </button>
                          )}
                        </div>
                        <time dateTime={new Date(item.updated).toISOString()}>{when(item.updated)}</time>
                        <div className="home-item-actions">
                          <button
                            aria-label={'重命名 ' + item.name}
                            title="重命名"
                            disabled={active && !canRename}
                            onClick={() => rename(item)}
                          >
                            <Pencil />
                          </button>
                          <button
                            aria-label={'删除 ' + item.name}
                            title="删除"
                            disabled={active && !canRemove}
                            onClick={() => remove(item)}
                          >
                            <Trash2 />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  {found.length > limit && (
                    <button className="home-more" onClick={() => setLimit(limit + 30)}>
                      显示更多
                      <ChevronDown />
                    </button>
                  )}
                  {!found.length && (
                    <div className="home-empty" role="status">
                      {busy ? (
                        '正在读取项目…'
                      ) : !projects.length ? (
                        '还没有云端项目。可以导入已有论文，也可以从空白页开始。'
                      ) : (
                        <>
                          没有匹配的项目
                          <button
                            onClick={() => {
                              setQuery('');
                              setFilter('all');
                            }}
                          >
                            查看全部
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </section>
            )}
            <footer className="home-footer">
              <span>
                {!user ? (
                  '支持 DOCX、TeX 和 .paperalong 工作稿'
                ) : (
                  <>{'云端空间 · ' + amount(user.used) + ' / ' + amount(user.quota)}</>
                )}
              </span>
              {title && (
                <button onClick={sample}>
                  <BookOpen />
                  打开示例稿
                </button>
              )}
            </footer>
          </div>
        )}
      </fieldset>
      {busy && (
        <span role="status" className="home-busy">
          <span className="spinner" />
          正在处理…
        </span>
      )}
    </section>
  );
  return current ? (
    <Overlay back={back} busy={busy}>
      {content}
    </Overlay>
  ) : (
    content
  );
}

// Paper, manuscript lines and a fountain pen drawn with the brand's two inks.
function Folio() {
  return (
    <svg aria-hidden="true" className="home-folio" viewBox="0 0 402 245" fill="none">
      <g stroke="#bcdcd0" strokeOpacity=".17">
        {[57, 82, 107, 132, 157, 182, 207].map((r) => (
          <circle key={r} cx="255" cy="170" r={r} />
        ))}
        <path d="M8 185 360 16M93 5l167 240M71 229 364 48M50 125h330" />
      </g>
      <g transform="rotate(12 234 130)">
        <rect x="145" y="38" width="163" height="226" rx="6" fill="#275c52" stroke="#90b6a4" />
        <path d="M157 58h95m-95 11h73m-73 8h123" stroke="#8fbaaa" />
      </g>
      <g transform="rotate(-10 219 151)">
        <rect x="132" y="41" width="160" height="227" rx="4" fill="#103f36" />
        <path d="M122 37h137l22 23v203H122z" fill="#faf5e6" />
        <path d="M259 37v23h22" fill="#dccda9" />
        <path d="M139 61h63" stroke="#236155" strokeWidth="5" />
        <path d="M139 73h39" stroke="#bb9557" strokeWidth="2.5" />
        <g stroke="#8fa99b" strokeWidth="1.7">
          {[92, 100, 108, 116, 124, 170, 178, 186, 194, 202, 210].map((y, i) => (
            <path
              key={y}
              d={'M139 ' + y + 'h' + [117, 105, 124, 111, 63, 103, 122, 82, 115, 122, 73][i]}
            />
          ))}
        </g>
        <path d="M138 108h79M137 178h88" stroke="#dfba63" strokeWidth="6" opacity=".58" />
        <path d="M138 148c24 12 32-19 56-4s36 8 67-12" stroke="#27715e" strokeWidth="1.7" />
        <path d="M138 155h121" stroke="#d5cab0" />
      </g>
      <g transform="rotate(38 283 148)">
        <path d="M273 68h21v116l-10 37-11-37z" fill="#10392f" stroke="#ddbc7c" />
        <rect x="273" y="32" width="21" height="57" rx="7" fill="#153d35" stroke="#efce87" />
        <path d="M278 38v29m-5 15h21m-21 9h21m-21 90h21" stroke="#edce8d" strokeWidth="3" />
        <path d="m274 184 10 35 9-35z" fill="#e6c486" />
        <path d="M284 217v-23" stroke="#845b2d" />
        <circle cx="284" cy="194" r="2" fill="#835f31" />
      </g>
      <path
        d="M342 60v23m-11-11h22m-31 16v11m-6-5h12M81 123v19m-9-9h18"
        stroke="#e8c67d"
        strokeWidth="2"
      />
    </svg>
  );
}
