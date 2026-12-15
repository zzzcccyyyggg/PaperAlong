import { createRoot } from 'react-dom/client';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  ArrowDownToLine,
  LayoutGrid,
  BookmarkCheck,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  Cloud,
  CloudCheck,
  CloudAlert,
  FilePlus2,
  FolderOpen,
  Highlighter,
  History,
  List,
  LockKeyhole,
  Menu,
  Maximize2,
  MessageSquareText,
  Minus,
  NotebookPen,
  PanelLeft,
  PanelRight,
  PencilLine,
  Plus,
  Redo2,
  Settings2,
  Share2,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import {
  displayText,
  targetFor,
  sameTarget,
  translate,
  MAX_SELECTION,
  type Block,
  type Target,
} from './document/model';
import {
  openSession,
  saveSession,
  checkFile,
  isPackage,
  type Note,
  type Session,
} from './workspace/session';
import { Reader, Original } from './ui/Reader';
import { WordTools } from './ui/WordTools';
import { matches, type TypingFormat } from './ui/wordFormatView';
import { flushSync } from 'react-dom';
import { moveCaret, textRange, passageAt, type Editing, type Caret } from './ui/body';
import { currentPassage, replaceSelection } from './document/passage';
import { QuickAssistant, type QuickAction } from './ui/SelectionTools';
import { SourceLookup } from './ui/SourceLookup';
import { Library } from './ui/Library';
import { ordered } from './workspace/citations';
import { Assistant, EditDialog } from './ui/Assistant';
import { Dialog, download } from './ui/shared';
import { readingPlace, restorePlace } from './ui/readingPlace';
import { Records } from './ui/Records';
import './style.css';
import { MobileViewport } from './ui/MobileViewport';
import { Writer } from './ui/Writer';
import { WritingDrafts, type WritingDraft } from './workspace/drafts';

import { account, getProject, listProjects, type Account, type Binding } from './workspace/projects';
import { Projects, type OpenDocument } from './ui/Projects';
import { useCloud, labels } from './ui/useCloud';
import { ImportPaper, type ImportCandidate } from './ui/ImportPaper';
import { NewPaper, AddText } from './ui/Compose';
import './ui/projects.css';
import type { Focus } from './ui/Home';
import { Resume } from './ui/Resume';
import { resumeItems, type ResumeItem } from './workspace/resume';
import { PaperSearch } from './ui/PaperSearch';
import './ui/workbench.css';
import { SiteProvider, SiteMark, SiteLinks } from './ui/Site';
import { SessionGuard } from './ui/SessionGuard';

type Panel = 'assistant' | 'notes' | 'records';
type Modal =
  | 'lookup'
  | 'library'
  | 'quick'
  | 'projects'
  | 'resume'
  | 'new'
  | 'insert'
  | 'writer'
  | 'edit'
  | 'export'
  | 'settings'
  | 'preferences'
  | 'note'
  | null;

const sampleName = '城市绿荫与夏季步行舒适度.docx';
const isMobile = () => matchMedia('(max-width: 850px)').matches;
const errorText = (e: unknown) => (e instanceof Error ? e.message : '操作失败，请重试。');

function readPreference(key: string, fallback: number, min: number, max: number) {
  try {
    const n = Number(localStorage.getItem('paperalong.' + key));
    return n >= min && n <= max ? n : fallback;
  } catch {
    return fallback;
  }
}

function App() {
  const [doc, setDoc] = useState<{
    session: Session;
    restored: boolean;
    demo: boolean;
    key: number;
    binding?: Binding;
    fresh?: boolean;
    focus?: Focus;
  }>();
  const [profile, setProfile] = useState<Account>({ enabled: false, user: null, registration: false });
  const [candidate, setCandidate] = useState<ImportCandidate>();
  const [newFromHome, setNewFromHome] = useState(false);
  const beforeSwitch = useRef<() => Promise<boolean>>(async () => true);
  const [loading, setLoading] = useState('');
  const [error, showError] = useState('');
  const [model, setModel] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const serial = useRef(0);
  const pending = useRef<() => boolean>(() => false);
  const discarded = useCallback(() => pending.current(), []);
  const show: OpenDocument = (session, binding, fresh = false, focus) => {
    setCandidate(undefined);
    setNewFromHome(false);
    pending.current = () => false;
    beforeSwitch.current = async () => true;
    setLoading('');
    showError('');
    setDoc({ session, binding, fresh, focus, demo: false, restored: !fresh, key: ++serial.current });
  };
  useEffect(() => {
    function warn(e: BeforeUnloadEvent) {
      if (discarded()) {
        e.preventDefault();
        e.returnValue = true;
      }
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [discarded]);
  // A reload stays with the active manuscript. A fresh visit always starts
  // at the project index and never downloads someone else's recent paper.
  const tabKey = 'paperalong.active';
  useLayoutEffect(() => {
    if (!doc) return;
    try {
      if (doc.binding) sessionStorage.setItem(tabKey, doc.binding.project.id);
      else sessionStorage.removeItem(tabKey);
    } catch {
      /* Session storage can be unavailable for local files. */
    }
  }, [doc]);
  function leaveProject() {
    ++serial.current;
    pending.current = () => false;
    beforeSwitch.current = async () => true;
    setDoc(undefined);
    setLoading('');
    setCandidate(undefined);
    setNewFromHome(false);
    try {
      sessionStorage.removeItem(tabKey);
    } catch {
      /* optional tab memory */
    }
  }
  function openLocal(session: Session, name: string, demo: boolean) {
    setCandidate(undefined);
    pending.current = () => false;
    // load() reserved this key before parsing and uses it again to clear the busy state.
    setDoc({ session, restored: isPackage(name), demo, key: serial.current });
  }
  async function load(file?: File, boot = false) {
    if (!(await beforeSwitch.current())) return;
    const key = ++serial.current;
    setLoading(file ? '正在打开论文…' : boot ? '正在加载工作台…' : '正在打开示例稿…');
    showError('');
    try {
      if (boot && location.protocol !== 'file:') {
        const a = await account();
        if (key !== serial.current) return;
        setProfile(a);
        if (a.enabled) {
          let id: string | null = null;
          try {
            const navigation = performance.getEntriesByType('navigation')[0] as
              | PerformanceNavigationTiming
              | undefined;
            if (navigation?.type === 'reload') id = sessionStorage.getItem(tabKey);
          } catch {
            /* No tab memory. */
          }
          if (a.user && id) {
            const owner = a.user.username;
            const { projects } = await listProjects(owner);
            const current = projects.find((p) => p.id === id);
            if (current && key === serial.current) {
              setLoading('正在恢复当前项目…');
              const data = await getProject(owner, current);
              if (key === serial.current) show(data.session, data.binding);
            }
          }
          return;
        }
      }
      if (file) checkFile(file.name, file.size);
      const name = file?.name ?? sampleName;
      const data = file
        ? await file.arrayBuffer()
        : await fetch('/canopy.docx').then((r) => {
            if (!r.ok) throw Error('示例稿读取失败，请打开本地文稿。');
            return r.arrayBuffer();
          });
      const session = await openSession(name, new Uint8Array(data));
      if (key !== serial.current) return;
      if (file && profile.user) {
        setCandidate({ fileName: name, session, user: profile.user });
      } else openLocal(session, name, !file);
    } catch (e) {
      if (key === serial.current) showError(errorText(e));
    } finally {
      if (key === serial.current) setLoading('');
    }
  }
  useEffect(() => {
    void load(undefined, true);
    if (location.protocol !== 'file:')
      void fetch('/api/status')
        .then((r) => r.json())
        .then((d) => setModel(d.model || ''))
        .catch(() => {});
    const drag = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    window.addEventListener('dragover', drag);
    return () => window.removeEventListener('dragover', drag);
  }, []);
  return (
    <SiteProvider site={profile.site}>
      <SessionGuard profile={profile} update={setProfile} />
      <main
        onDrop={(e) => {
          e.preventDefault();
          if (document.querySelector('dialog[open]')) return;
          const files = e.dataTransfer.files;
          if (files.length > 1) showError('一次只能导入一篇论文，请选择一个文件。');
          else if (files[0]) void load(files[0]);
        }}
      >
        <MobileViewport />
        <input
          type="file"
          ref={fileInput}
          id="open-file"
          hidden
          accept=".tex,.docx,.paperalong"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void load(f);
          }}
        />
        {doc ? (
          <Workspace
            key={doc.key}
            session={doc.session}
            restored={doc.restored}
            demo={doc.demo}
            model={
              profile.enabled && !profile.user
                ? ''
                : profile.site?.hosted
                  ? (profile.model ?? '')
                  : model
            }
            profile={profile}
            setProfile={setProfile}
            initial={doc.binding}
            fresh={!!doc.fresh}
            initialFocus={doc.focus}
            show={show}
            beforeSwitch={beforeSwitch}
            reset={leaveProject}
            open={() => fileInput.current?.click()}
            sample={() => void load()}
            pending={pending}
          />
        ) : profile.enabled && !loading ? (
          <>
            <Projects
              account={profile}
              setAccount={setProfile}
              prepare={async () => true}
              open={show}
              local={() => fileInput.current?.click()}
              sample={() => void load()}
              create={() => setNewFromHome(true)}
              reset={leaveProject}
              close={() => {}}
            />
            {newFromHome && (
              <NewPaper
                user={profile.user}
                prepare={async () => true}
                open={show}
                close={() => setNewFromHome(false)}
              />
            )}
          </>
        ) : (
          <div className="splash">
            <SiteMark width={52} />
            {!loading && (
              <button className="main-btn" onClick={() => fileInput.current?.click()}>
                导入论文
              </button>
            )}
          </div>
        )}
        {candidate && (
          <ImportPaper
            candidate={candidate}
            open={show}
            local={() => openLocal(candidate.session, candidate.fileName, false)}
            close={() => setCandidate(undefined)}
          />
        )}
        {loading && (
          <div className="busy" role="status">
            <span className="spinner" />
            {loading}
          </div>
        )}
        {error && (
          <Dialog title="无法打开文稿" close={() => showError('')}>
            <div className="edit-body">
              <p>{error}</p>
              {!doc && (
                <button className="main-btn" onClick={() => void load(undefined, true)}>
                  重新加载工作台
                </button>
              )}
            </div>
          </Dialog>
        )}
      </main>
    </SiteProvider>
  );
}

function Workspace({
  session,
  restored,
  demo,
  model,
  open,
  sample,
  pending,
  beforeSwitch,
  profile,
  setProfile,
  initial,
  show,
  reset,
  fresh,
  initialFocus,
}: {
  initialFocus?: Focus;
  beforeSwitch: { current: () => Promise<boolean> };
  profile: Account;
  setProfile: (value: Account) => void;
  initial?: Binding;
  fresh: boolean;
  show: OpenDocument;
  reset: () => void;
  session: Session;
  restored: boolean;
  demo: boolean;
  model: string;
  open: () => void;
  sample: () => void;
  pending: { current: () => boolean };
}) {
  const { book, discussions } = session;
  const discussionRevision = useSyncExternalStore(discussions.subscribe, discussions.revision);
  const [drafts] = useState(() => session.drafts ?? new WritingDrafts());
  const [, refreshDrafts] = useState(0);
  const [handoff, setHandoff] = useState<{ draft: WritingDraft; room: number }>();
  const [showDrafts, setShowDrafts] = useState(false);
  const [selection, setSelection] = useState<Target | undefined>(() =>
    demo ? targetFor(book.blocks[4]) : session.selection,
  );
  const [version, refresh] = useState(0);
  const [left, setLeft] = useState(() => innerWidth > 1090);
  const [right, setRight] = useState(() => !isMobile());
  const [tab, setTab] = useState<Panel>('assistant');
  useEffect(() => {
    if (!right || tab !== 'assistant') setHandoff(undefined);
  }, [right, tab]);
  const [resumeFilter, setResumeFilter] = useState<Focus>();
  const [modal, setModal] = useState<Modal>(null);
  const [composition, setComposition] = useState(() =>
    session.composition
      ? {
          id: book.blocks[session.composition.index].id,
          value: session.composition.value,
          offset: session.composition.offset,
          relocated: session.composition.relocated,
        }
      : undefined,
  );
  const [lookup, setLookup] = useState<{ number: number; passage: string }>();
  const [action, setAction] = useState<QuickAction>('ask');
  const [insertAt, setInsertAt] = useState(book.blocks.at(-1)!.id);
  const insertOffset = useRef<number | undefined>(undefined);
  const pointerCaret = useRef<Caret | undefined>(undefined);
  const unexported = useRef(fresh && !initial);
  const [note, setNote] = useState('');
  const [notes, setNotes] = useState<Note[]>(session.notes);
  const [preview, setPreview] = useState<Uint8Array>();
  const [wordZoom, setWordZoom] = useState(0);
  const [size, setSize] = useState(() => readPreference('size', 17, 14, 26));
  const [spacing, setSpacing] = useState(() => readPreference('spacing', 1.95, 1.4, 2.5));
  useEffect(() => {
    try {
      localStorage.setItem('paperalong.size', String(size));
      localStorage.setItem('paperalong.spacing', String(spacing));
    } catch {
      /* Storage may be disabled for local files. */
    }
  }, [size, spacing]);
  const [saving, setSaving] = useState(false);
  const [outline, setOutline] = useState('');
  const [problem, setProblem] = useState('');
  const [message, setMessage] = useState(
    restored ? (initial ? '已恢复云端项目' : '已恢复工作稿和阅读位置') : '',
  );
  const scroll = useRef<HTMLDivElement>(null);
  const place = useRef(session.place);
  const snapshot = useRef({
    notes: session.notes,
    revision: discussions.revision(),
    drafts: drafts.revision,
    hadRecords: discussions.hasContent,
    composition,
  });
  useLayoutEffect(() => {
    if (!preview && scroll.current) restorePlace(scroll.current, place.current);
  }, [preview, size, spacing, wordZoom]);
  function remember() {
    if (scroll.current) place.current = readingPlace(scroll.current);
  }
  useEffect(() => () => discussions.dispose(), [discussions]);
  useLayoutEffect(() => {
    discussions.accountName = initial?.owner ?? profile.user?.username;
  }, [discussions, profile.user, initial]);
  function pendingText(): Session['composition'] {
    if (!composition?.value) return;
    // Undo can detach an entire insertion, without a replacement range.
    // Keep its real anchor in memory for redo, but never reuse an offset
    // from the removed line in a different one, even if it happens to fit.
    const at = book.get(composition.id);
    let index = book.blocks.indexOf(at);
    if (!book.canInsertAfter(at)) {
      const before = book.blocks.findLastIndex((b, i) => i < index && book.canInsertAfter(b));
      index = before < 0 ? book.blocks.findIndex((b) => book.canInsertAfter(b)) : before;
    }
    const relocated = composition.relocated || book.blocks[index]?.id !== composition.id;
    return {
      index,
      value: composition.value,
      offset: relocated ? undefined : composition.offset,
      relocated: relocated ? true : undefined,
    };
  }
  function liveSession(): Session {
    return {
      book,
      notes,
      selection,
      discussions,
      drafts,
      place: place.current,
      composition: pendingText(),
    };
  }
  function capture(): Session {
    remember();
    return liveSession();
  }
  const items = useMemo(
    () => resumeItems(liveSession()),
    [version, selection, notes, composition, discussionRevision, drafts.revision],
  );
  const queue = useCloud(initial, capture, (user) => setProfile({ ...profile, user }));
  const state = queue?.state;
  const status = state ? labels[state.phase] : undefined;
  const warning = state && ['failed', 'changed', 'conflict'].includes(state.phase);
  const previous = useRef({ version, selection, notes, drafts: drafts.revision, composition });
  useLayoutEffect(() => {
    if (!queue) return;
    const last = previous.current;
    if (
      last.version !== version ||
      last.notes !== notes ||
      last.drafts !== drafts.revision ||
      last.composition !== composition
    )
      queue.change();
    else if (last.selection !== selection) queue.navigate();
    previous.current = { version, selection, notes, drafts: drafts.revision, composition };
  }, [version, selection, notes, drafts.revision, composition, queue]);
  useLayoutEffect(() => queue && discussions.subscribe(queue.change), [discussions, queue]);
  useLayoutEffect(() => {
    const area = scroll.current;
    if (!area || !queue) return;
    let moved = false;
    const gesture = () => {
      moved = true;
    };
    const reading = () => {
      if (moved) {
        queue.navigate();
        moved = false;
      }
    };
    area.addEventListener('wheel', gesture, { passive: true });
    area.addEventListener('touchmove', gesture, { passive: true });
    area.addEventListener('scroll', reading);
    return () => {
      area.removeEventListener('wheel', gesture);
      area.removeEventListener('touchmove', gesture);
      area.removeEventListener('scroll', reading);
    };
  }, [preview, queue]);
  const isWord = book.file.format === 'docx';
  const name = book.file.name;
  const title = name.replace(/\.[^.]+$/, '');
  const current = selection?.block;
  const writing = selection ? drafts.find(selection) : undefined;
  const inlineEditing = modal === 'edit' && !!selection && !current?.cell;
  const select = useCallback((value?: Target) => {
    setSelection((previous) => (sameTarget(previous, value) ? previous : value));
    if (!value) window.getSelection()?.removeAllRanges();
  }, []);
  function quick(action: QuickAction) {
    setAction(action);
    setHandoff(undefined);
    setModal('quick');
  }
  const ime = useRef(false);
  const typingFormat = useRef<TypingFormat>(undefined);
  const locked = inlineEditing;
  const editing: Editing = {
    ime,
    tip: setMessage,
    replace(p, value, typing) {
      if (!currentPassage(book.blocks, p)) throw Error('原文已变化，请重新选择。');
      const font = matches(p, typingFormat.current) ? typingFormat.current?.style : undefined;
      const caret = book.replaceRange(p.first, p.start, p.last, p.end, value, typing, font);
      typingFormat.current = font && value ? { ...caret, style: font } : undefined;
      flushSync(() => afterChange(false, false, undefined, true));
      return caret;
    },
    history(undo) {
      typingFormat.current = undefined;
      const changed = undo ? book.undo() : book.redo();
      if (!changed) return;
      flushSync(() => afterChange(false, false, undefined, true));
      return { block: changed, offset: book.lastEdit!.after.end };
    },
  };
  const sources = useMemo(
    () => ({
      numbers: new Set(ordered(discussions.library).map(({ entry }) => entry.number)),
      open: (number: number, block: Block) => {
        if (locked) return;
        select(targetFor(block));
        setLookup({ number, passage: targetFor(block).original });
        setModal('lookup');
      },
    }),
    [discussions.library, locked],
  );
  const sampleProposal =
    demo && !writing && !version && current === book.blocks[4] && selection?.original === current?.text;
  const headings = useMemo(
    () => book.blocks.filter((b) => ['heading', 'subheading'].includes(b.kind)),
    [book, version],
  );
  const marked = useMemo(() => new Set(notes.map((n) => n.id)), [notes]);
  const chars = useMemo(
    () => book.blocks.reduce((n, b) => n + b.text.replace(/\s/gu, '').length, 0),
    [book, version],
  );

  useEffect(() => {
    const resize = () => {
      setLeft(innerWidth > 1090);
      setRight(!isMobile());
    };
    const desktop = matchMedia('(min-width: 1091px)'),
      phone = matchMedia('(max-width: 850px)');
    desktop.addEventListener('change', resize);
    phone.addEventListener('change', resize);
    return () => {
      desktop.removeEventListener('change', resize);
      phone.removeEventListener('change', resize);
    };
  }, []);
  useEffect(() => {
    if (!message) return;
    const id = setTimeout(() => setMessage(''), 2600);
    return () => clearTimeout(id);
  }, [message]);
  function unsaved() {
    if (ime.current) return true;
    if (queue) return queue.unsaved || modal === 'note';
    return (
      book.dirty ||
      unexported.current ||
      modal === 'writer' ||
      composition !== snapshot.current.composition ||
      drafts.revision !== snapshot.current.drafts ||
      modal === 'note' ||
      modal === 'edit' ||
      (notes !== snapshot.current.notes && (notes.length > 0 || snapshot.current.notes.length > 0)) ||
      (discussions.revision() !== snapshot.current.revision &&
        (discussions.hasContent || snapshot.current.hadRecords))
    );
  }
  async function prepare() {
    if (discussions.records.some((r) => r.data.busy))
      throw Error('助手仍在生成回答，请等待完成或停止生成。');
    if (queue) await queue.flush();
    return !unsaved() || confirm('当前文稿有尚未保存的修改、草稿、笔记或讨论。仍要切换吗？');
  }
  useLayoutEffect(() => {
    pending.current = unsaved;
    beforeSwitch.current = async () => {
      try {
        return await prepare();
      } catch (e) {
        setProblem(errorText(e));
        return false;
      }
    };
    return () => {
      pending.current = () => false;
      beforeSwitch.current = async () => true;
    };
  });
  useEffect(() => {
    const area = scroll.current;
    if (!area || preview) return;
    const list = Array.from(area.querySelectorAll<HTMLElement>('h2[data-block], h3[data-block]'));
    const update = () => {
      let id = list[0]?.dataset.block ?? '';
      const limit = area.getBoundingClientRect().top + 140;
      for (const node of list) {
        if (node.getBoundingClientRect().top > limit) break;
        id = node.dataset.block!;
      }
      setOutline(id);
    };
    update();
    area.addEventListener('scroll', update, { passive: true });
    return () => area.removeEventListener('scroll', update);
  }, [headings, preview]);

  function go(id: string, center: boolean | 'nearest' = false, keepSide = false) {
    setPreview(undefined);
    if (innerWidth <= 1090) setLeft(false);
    if (isMobile() && !keepSide) setRight(false);
    requestAnimationFrame(() => {
      const node = scroll.current?.querySelector<HTMLElement>('[data-block="' + CSS.escape(id) + '"]');
      node?.scrollIntoView({
        block: center === 'nearest' ? 'nearest' : center ? 'center' : 'start',
        behavior: 'instant',
      });
      if (!id) scroll.current?.scrollTo(0, 0);
    });
  }
  function locateRecord(target: Target, openChat = false) {
    window.getSelection()?.removeAllRanges();
    select(target);
    go(target.block.id, true, openChat);
    if (openChat) side();
  }
  function locateNote(n: Note) {
    const b = book.get(n.id);
    go(b.id, true);
    if (b.id !== n.id) {
      select(targetFor(b));
      setMessage('原文已移除，已定位到附近');
      return;
    }
    if (n.target.passage ? currentPassage(book.blocks, n.target.passage) : n.target.block === b) {
      select(n.target);
      return;
    }
    const source = n.target.block.text.slice(n.target.start, n.target.end);
    const pos = b.text.indexOf(source);
    if (pos !== -1 && pos === b.text.lastIndexOf(source)) select(targetFor(b, pos, pos + source.length));
    else {
      select(targetFor(b));
      setMessage('原句有变化，已定位到附近');
    }
  }
  function side(target: Panel = 'assistant') {
    setRight(true);
    setShowDrafts(false);
    setTab(target);
    if (innerWidth <= 1090) setLeft(false);
  }
  function edit(focus = false) {
    if (!selection) {
      setMessage('请先划选文字');
      return;
    }
    if (current?.readonly) {
      setProblem(current.readonly);
      return;
    }
    window.getSelection()?.removeAllRanges();
    if (selection.passage || (queue && current?.cell) || focus || isMobile() || writing)
      write(selection);
    else setModal('edit');
  }
  function write(t: Target) {
    if (t.original.length > MAX_SELECTION * 2) {
      setProblem('选文过长，请先划选要编辑的句子。');
      return;
    }
    window.getSelection()?.removeAllRanges();
    setHandoff(undefined);
    setPreview(undefined);
    setSelection(t);
    if (isMobile()) setRight(false);
    setModal('writer');
  }
  function transferSuggestion(text: string) {
    if (!selection || current?.readonly || selection.original.length > MAX_SELECTION * 2) return;
    const existing = drafts.find(selection);
    if (
      existing &&
      existing.value !== text &&
      !confirm('该选文已有一份草稿。用这条建议替换草稿？正文会保持原样。')
    )
      return;
    if (!existing || existing.value !== text)
      keepDraft({ target: selection, value: text, start: text.length, end: text.length });
    write(selection);
  }
  function pickResume(item: ResumeItem) {
    setModal(null);
    if (innerWidth <= 1090) setLeft(false);
    if (item.kind === 'draft') write(item.target);
    else if (item.kind === 'composition') startInsertion();
    else if (item.kind === 'proposal') {
      discussions.select(item.entry.room);
      setHandoff(undefined);
      locateRecord(item.target, true);
    } else locateNote(item.note);
  }
  function resume(focus?: Focus) {
    if (focus) {
      const matches = items.filter((i) =>
        focus === 'proposal' ? i.kind === 'proposal' : i.kind === 'draft' || i.kind === 'composition',
      );
      if (matches.length === 1) {
        pickResume(matches[0]);
        return;
      }
      if (!matches.length) focus = undefined;
    }
    setResumeFilter(focus);
    setModal('resume');
  }
  useEffect(() => {
    if (initialFocus) resume(initialFocus);
  }, []);
  function cancelInline() {
    if (queue && selection) {
      drafts.remove(selection);
      refreshDrafts(drafts.revision);
    }
    setModal(null);
  }
  function keepDraft(draft: WritingDraft) {
    if (draft.value === draft.target.original) drafts.remove(draft.target);
    else drafts.save(draft);
    refreshDrafts(drafts.revision);
  }
  function finishWriting(ask: boolean) {
    if (!selection) return;
    const kept = drafts.find(selection);
    setModal(null);
    go(selection.block.id, 'nearest', ask);
    if (ask) {
      setHandoff(kept ? { draft: kept, room: discussions.current.id } : undefined);
      side();
    } else if (kept)
      setMessage(queue ? '已保留草稿，自动同步到项目' : '草稿已暂存，导出私人工作稿可保留');
  }
  function commitWriting(text: string, next?: Target) {
    if (!selection) return;
    replaceSelection(book, selection, text);
    drafts.remove(selection);
    afterChange(false, false, next);
    if (!next) setMessage('修改已应用，可撤销');
  }
  function annotate() {
    if (selection) {
      setNote('');
      setModal('note');
    }
  }
  function afterChange(accepted = false, keepSide = false, next?: Target, stay = false) {
    const edit = book.lastEdit;
    if (!edit) return;
    if (edit.formatting) {
      refresh((v) => v + 1);
      return;
    }
    setHandoff(undefined);
    const changes = edit.passages ?? (edit.structural ? [] : [edit]);
    // All ranges describe the same pre-edit document. A join may reuse
    // the other endpoint's id, so translate this anchor exactly once.
    if (composition?.offset != null)
      setComposition((previous) => {
        if (previous?.offset == null) return previous;
        const change = changes.find((c) => c.before.block.id === previous.id);
        if (!change) return previous;
        const pos = targetFor(change.before.block, previous.offset, previous.offset);
        const next = translate(pos, change);
        return next === pos
          ? { ...previous, id: change.after.block.id, offset: undefined, relocated: true }
          : { ...previous, id: next.block.id, offset: next.end };
      });
    for (const change of changes) {
      discussions.changed(change, accepted && !edit.structural);
      drafts.changed(change);
      setNotes((list) => {
        const next = list.map((n) => {
          const moved = translate(n.target, change);
          return moved === n.target ? n : { ...n, id: moved.block.id, target: moved };
        });
        return next.every((n, i) => n === list[i]) ? list : next;
      });
    }
    const target = next ?? edit.after;
    setSelection(stay || !target.block.text.trim() || target.start === target.end ? undefined : target);
    setModal(next ? 'writer' : null);
    refresh((v) => v + 1);
    if (!stay) window.getSelection()?.removeAllRanges();
    if (!next && !stay) go(edit.after.block.id, keepSide ? true : 'nearest', keepSide);
  }
  function apply(text: string, accepted = false) {
    if (!selection) return;
    try {
      replaceSelection(book, selection, text);
      if (accepted && book.lastEdit?.structural)
        discussions.find(selection)?.update({ proposal: '', problem: '' });
      if (queue && inlineEditing) drafts.remove(selection);
      afterChange(accepted);
      setMessage('修改已应用，可撤销');
    } catch (e) {
      setProblem(errorText(e));
    }
  }
  const lastWritable = () => book.blocks.findLast((b) => book.canInsertAfter(b));
  function caretPosition() {
    const root = scroll.current?.querySelector<HTMLElement>('.manuscript');
    const pick = root && passageAt(root, book.blocks);
    if (pick && pick.first === pick.last && pick.start === pick.end)
      return { block: pick.first, offset: pick.start };
  }
  function startInsertion() {
    const pending = pendingText();
    const caret = pending ? undefined : (pointerCaret.current ?? caretPosition());
    pointerCaret.current = undefined;
    const block = pending
      ? book.blocks[pending.index]
      : (caret?.block ?? selection?.passage?.last ?? current ?? lastWritable());
    if (!block || !book.canInsertAfter(block)) {
      setProblem('请将光标放在可编辑的正文中。');
      return;
    }
    insertOffset.current = pending?.offset ?? caret?.offset;
    setInsertAt(block.id);
    setModal('insert');
  }
  function insertText(again: boolean) {
    if (!composition) return;
    const at = book.get(insertAt);
    const index = book.blocks.indexOf(at);
    const n = book.blocks.length;
    const offset = insertOffset.current;
    const caret =
      offset != null ? book.replaceRange(at, offset, at, offset, composition.value) : undefined;
    if (!caret) book.insertAfter(at, composition.value);
    const last = caret?.block ?? book.blocks[index + book.blocks.length - n];
    setComposition(undefined);
    afterChange();
    setSelection(targetFor(last));
    go(last.id, 'nearest');
    if (again) {
      // A draft started at the caret must continue before the original
      // suffix, even when the first insertion created several lines.
      insertOffset.current = caret?.offset;
      setInsertAt(last.id);
      setModal('insert');
    } else setMessage('已添加到正文，可撤销');
  }
  function bibliography(lines: string[]) {
    const at = lastWritable();
    if (!at) throw Error('未找到可插入的位置，请先复制参考文献。');
    book.insertAfter(at, lines.join('\n'));
    afterChange();
    setMessage('已在正文末尾添加参考文献');
  }
  function restore(block: Block) {
    if (block.cell && block.cell.table < 0 && !confirm('删除整张表格及其内容？可以撤销。')) return;
    try {
      book.restore(block);
      afterChange(false, true);
      setMessage('已还原，可撤销');
    } catch (e) {
      setProblem(errorText(e));
    }
  }
  function history(undo: boolean) {
    if (ime.current) return;
    const root = scroll.current?.querySelector<HTMLElement>('.manuscript');
    if (root && document.activeElement === root) {
      const caret = editing.history(undo);
      if (caret) {
        moveCaret(root, caret);
        setMessage(undo ? '已撤销修改' : '已重做修改');
      }
      return;
    }
    typingFormat.current = undefined;
    const changed = undo ? book.undo() : book.redo();
    if (changed) {
      afterChange();
      setMessage(undo ? '已撤销修改' : '已重做修改');
    }
  }
  function keepEditorFocus(event: ReactMouseEvent) {
    if (document.activeElement?.matches('.manuscript')) event.preventDefault();
  }
  function withFile(action: (bytes: Uint8Array) => void, tracked = false) {
    setSaving(true);
    setTimeout(() => {
      try {
        action(book.export(tracked));
      } catch (e) {
        setProblem(errorText(e));
      } finally {
        setSaving(false);
      }
    }, 40);
  }
  function exportCopy(tracked: boolean) {
    withFile((data) => {
      download(
        Uint8Array.from(data).buffer,
        title + (tracked ? '_修订版' : '_副本') + '.' + book.file.format,
      );
      unexported.current = false;
      book.markSaved();
      setModal(null);
      setMessage('已发起下载，原文件未覆盖');
    }, tracked);
  }
  function savePrivateCopy() {
    try {
      remember();
      const data = saveSession(capture());
      download(Uint8Array.from(data).buffer, title + '.paperalong');
      snapshot.current = {
        notes,
        revision: discussions.revision(),
        drafts: drafts.revision,
        hadRecords: discussions.hasContent,
        composition,
      };
      unexported.current = false;
      book.markSaved();
      setModal(null);
      setMessage('已发起工作稿下载，请妥善保管');
    } catch (e) {
      setProblem(errorText(e));
    }
  }
  function scaleWord(step: number) {
    remember();
    const effective =
      wordZoom || Number(scroll.current?.querySelector<HTMLElement>('.word-surface')?.style.zoom) || 1;
    setWordZoom(Math.min(3, Math.max(0.25, Math.round((effective + step * 0.15) * 100) / 100)));
  }
  function layout() {
    if (preview) {
      setPreview(undefined);
    } else {
      remember();
      withFile(setPreview);
    }
  }
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        e.defaultPrevented ||
        document.querySelector('dialog[open]') ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLInputElement
      )
        return;
      if (ime.current) return;
      if (inlineEditing) {
        if (e.key === 'Escape') cancelInline();
        return;
      }
      if (e.key === 'F2' && selection && !preview) {
        e.preventDefault();
        edit(e.shiftKey);
        return;
      }
      if (e.key === 'Escape') {
        if (isMobile()) setRight(false);
        if (innerWidth <= 1090) setLeft(false);
      }
      if (e.altKey && e.key.toLowerCase() === 'k' && selection && !preview) {
        e.preventDefault();
        quick('ask');
        return;
      }
      if (e.altKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        resume();
        return;
      }
      if (!e.ctrlKey && !e.metaKey) return;
      if (e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setLeft(true);
        if (isMobile()) setRight(false);
        requestAnimationFrame(() =>
          document.querySelector<HTMLInputElement>('.paper-query input')?.focus(),
        );
        return;
      }
      switch (e.key.toLowerCase()) {
        case 'z':
          e.preventDefault();
          history(!e.shiftKey);
          break;
        case 's':
          e.preventDefault();
          setModal('export');
          break;
        case 'o':
          e.preventDefault();
          open();
          break;
        case 'k':
          e.preventDefault();
          side();
          requestAnimationFrame(() =>
            document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus(),
          );
          break;
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });

  return (
    <div className={'shell' + (left ? ' show-left' : '') + (right ? ' show-right' : '')}>
      <header className="top" inert={locked}>
        <button
          className="mobile-only icon-btn"
          onClick={() => {
            setLeft(true);
            setRight(false);
          }}
          aria-label="展开目录"
        >
          <Menu />
        </button>
        <button
          className="brand"
          onClick={() => setModal('projects')}
          title="项目首页"
          aria-label="返回项目首页"
        >
          <SiteMark width={34} />
        </button>
        <div className="file-name">
          <span className={'file-icon' + (isWord ? '' : ' tex')}>{isWord ? 'W' : 'T'}</span>
          <strong title={name}>{queue?.project.name ?? name}</strong>
          {demo && <span className="file-tag">示例稿</span>}
          {restored && !queue && <span className="file-tag">工作稿</span>}
          {!queue &&
            (book.dirty ||
              unexported.current ||
              composition !== snapshot.current.composition ||
              drafts.revision !== snapshot.current.drafts) && (
              <span title="有尚未导出的修改" className="unsaved">
                ●
              </span>
            )}
        </div>
        <div className="top-actions">
          <SiteLinks />
          {profile.enabled && (
            <button
              aria-label="我的项目"
              title={status || '我的项目'}
              className={'cloud-trigger ' + (warning ? 'warned' : queue ? 'connected' : '')}
              onClick={() => setModal('projects')}
            >
              {warning ? <CloudAlert /> : state?.phase === 'clean' ? <CloudCheck /> : <Cloud />}
              <span>{status ?? '我的项目'}</span>
              {queue && <small>{status}</small>}
            </button>
          )}
          <button aria-label="新建论文" title="新建论文" onClick={() => setModal('new')}>
            <FilePlus2 />
            <span>新建</span>
          </button>
          <button onClick={open} title="导入论文或工作稿 (Ctrl+O)" aria-label="导入论文">
            <FolderOpen />
            <span>导入论文</span>
          </button>
          <i />
          <button
            className="icon-btn"
            title="撤销 (Ctrl+Z)"
            aria-label="撤销"
            disabled={!book.canUndo}
            onMouseDown={keepEditorFocus}
            onClick={() => history(true)}
          >
            <Undo2 />
          </button>
          <button
            className="icon-btn"
            title="重做 (Ctrl+Shift+Z)"
            aria-label="重做"
            disabled={!book.canRedo}
            onMouseDown={keepEditorFocus}
            onClick={() => history(false)}
          >
            <Redo2 />
          </button>
          <button
            className="main-btn export"
            onClick={() => setModal('export')}
            aria-label="导出副本"
            title="导出副本 (Ctrl+S)"
          >
            <Download />
            <span>导出副本</span>
            <ChevronDown className="tiny" />
          </button>
        </div>
      </header>

      {left && (
        <button aria-label="收起目录" className="scrim left-scrim" onClick={() => setLeft(false)} />
      )}
      <nav className="outline" inert={locked} aria-label="文稿大纲">
        <div className="pane-heading">
          <span>
            <List />
            文稿大纲
          </span>
          <button title="收起目录" aria-label="收起目录" onClick={() => setLeft(false)}>
            <PanelLeft />
          </button>
        </div>
        <button
          className="work-resume"
          aria-label="继续写作"
          title="继续写作 (Alt + J)"
          onClick={() => resume()}
        >
          <BookmarkCheck />
          继续写作 <span>{items.length}</span>
        </button>
        <PaperSearch blocks={book.blocks} version={version} onPick={(t) => locateRecord(t)} />
        <div className="sections">
          {headings.map((b) => (
            <button
              key={b.id}
              className={(b.kind === 'subheading' ? 'depth ' : '') + (outline === b.id ? 'active' : '')}
              onClick={() => {
                setOutline(b.id);
                go(b.id);
              }}
            >
              {displayText(targetFor(b))}
            </button>
          ))}
          {!headings.length && <button onClick={() => go('')}>文稿开头</button>}
        </div>
        <div className="outline-bottom">
          <button onClick={() => side('notes')}>
            <NotebookPen />
            我的笔记<span>{notes.length}</span>
          </button>
          <button onClick={() => setModal('settings')}>
            <Settings2 />
            模型与隐私
          </button>
          <button
            onClick={() => {
              setModal('projects');
              if (innerWidth <= 1090) setLeft(false);
            }}
          >
            <LayoutGrid />
            {profile.enabled && !profile.user ? '登录项目空间' : '项目首页'}
          </button>
          <div className="local">
            <LockKeyhole />
            {queue ? '项目保存在云端' : '原文件留在本机'}
          </div>
        </div>
      </nav>

      <section className="canvas">
        <div className="toolbar" inert={locked}>
          {!left && (
            <button
              title="显示目录"
              aria-label="显示目录"
              className="not-mobile"
              onClick={() => setLeft(true)}
            >
              <PanelLeft />
            </button>
          )}
          <div className="switch">
            <button aria-pressed={!preview} onClick={() => preview && layout()}>
              <BookOpen />
              正文
            </button>
            <button aria-pressed={!!preview} onClick={() => !preview && layout()}>
              <FileText />
              {isWord ? '版式' : '源码'}
            </button>
          </div>
          <div className="tools">
            {!preview && (
              <>
                <button
                  className={'add-paragraph' + (composition ? ' pending-text' : '')}
                  aria-label={composition ? '继续草稿' : '打草稿'}
                  title={composition ? '继续未完成的草稿' : '先写草稿，确认后插入正文'}
                  onPointerDown={() => {
                    pointerCaret.current = caretPosition();
                  }}
                  onClick={() => startInsertion()}
                >
                  <Plus />
                  <span>{composition ? '继续草稿' : '打草稿'}</span>
                </button>
                {drafts.items.length > 0 && (
                  <button
                    className="draft-hub"
                    aria-label="查看写作草稿"
                    onClick={() => {
                      side('records');
                      setShowDrafts(true);
                    }}
                  >
                    草稿 {drafts.items.length}
                  </button>
                )}
                <button
                  className={isWord ? 'word-scale' : 'read-settings'}
                  title="阅读设置"
                  aria-label="阅读设置"
                  onClick={() => setModal('preferences')}
                >
                  {isWord ? (wordZoom ? Math.round(wordZoom * 100) + '%' : '缩放') : 'Aa'}
                </button>
                <i />
                <button className="not-mobile" disabled={!current} onClick={annotate}>
                  <Highlighter />
                  笔记
                </button>
                <button
                  className="not-mobile"
                  title="单独编辑选文 (F2)"
                  disabled={!current || !!current.readonly}
                  onClick={() => edit()}
                >
                  <PencilLine />
                  {writing ? '续写' : '编辑'}
                </button>
                <button
                  className="not-mobile"
                  aria-label="专注写作"
                  title="专注写作 (Shift+F2)"
                  disabled={!current || !!current.readonly}
                  onClick={() => edit(true)}
                >
                  <Maximize2 />
                </button>
              </>
            )}
            <button className="mobile-only" onClick={() => side()} aria-label="打开助手">
              <Sparkles />
            </button>
            <button
              className="not-mobile"
              aria-label={right ? '收起助手' : '显示助手'}
              onClick={() => setRight(!right)}
            >
              <PanelRight />
            </button>
          </div>
        </div>
        {isWord && !preview && (
          <WordTools
            book={book}
            selection={selection}
            scroll={scroll}
            typing={typingFormat}
            clearSelection={() => setSelection(undefined)}
            ime={ime}
            version={version}
            locked={locked}
            tip={setMessage}
            changed={(target) =>
              flushSync(() => {
                afterChange(false, false, undefined, true);
                setSelection(target);
              })
            }
          />
        )}
        {preview ? (
          <Original data={preview} tex={!isWord} />
        ) : (
          <div
            className={isWord ? 'reading word-reading' : 'reading'}
            ref={scroll}
            style={{ '--size': size + 'px', '--leading': spacing } as CSSProperties}
          >
            <Reader
              word={book.file.wordLayout}
              version={version}
              zoom={wordZoom}
              blocks={book.blocks}
              editing={editing}
              fresh={fresh && version === 0}
              sources={sources}
              onQuick={quick}
              onCite={() => {
                setLookup(undefined);
                setModal('lookup');
              }}
              editor={
                inlineEditing && selection
                  ? {
                      target: selection,
                      commit: apply,
                      cancel: cancelInline,
                      sync: queue ? keepDraft : undefined,
                      status,
                    }
                  : undefined
              }
              active={selection}
              noted={marked}
              onSelect={select}
              hasDraft={!!writing}
              onEdit={() => edit()}
              onNote={annotate}
              onAsk={() => side()}
              onClear={() => select()}
              onCaret={() => setSelection(undefined)}
            />
          </div>
        )}
        <div className="statusline">
          <span>{chars.toLocaleString('zh-CN')} 字</span>
          <span>{status ?? (book.dirty ? '有未导出的修改' : '保留原件')}</span>
          <span>
            {preview
              ? '只读预览'
              : selection
                ? '已选 ' + displayText(selection).length + ' 字'
                : '点击正文输入，划选文字问 AI'}
          </span>
        </div>
      </section>

      {right && (
        <button aria-label="收起助手" className="scrim right-scrim" onClick={() => setRight(false)} />
      )}
      <aside className="sidebar" inert={locked} aria-label="改稿工具">
        <div className="pane-heading tab-row">
          <button aria-pressed={tab === 'assistant'} onClick={() => setTab('assistant')}>
            <Sparkles />
            AI 助手
          </button>
          <button aria-pressed={tab === 'notes'} onClick={() => setTab('notes')}>
            <NotebookPen />
            笔记{notes.length > 0 ? ' ' + notes.length : ''}
          </button>
          <button aria-pressed={tab === 'records'} onClick={() => setTab('records')}>
            <History />
            记录
          </button>
          <button aria-label="关闭侧栏" title="收起侧栏" onClick={() => setRight(false)}>
            <X />
          </button>
        </div>
        <div className="side-content" hidden={tab !== 'assistant'}>
          <Assistant
            key={JSON.stringify([version, current?.id, selection?.start, selection?.end])}
            target={selection}
            writing={writing}
            handoff={right && tab === 'assistant' ? handoff : undefined}
            onDetach={() => setHandoff(undefined)}
            onWrite={write}
            onDraft={transferSuggestion}
            model={model}
            sample={sampleProposal}
            discussions={discussions}
            blocks={book.blocks}
            onSetup={() => setModal(profile.enabled && !profile.user ? 'projects' : 'settings')}
            onCite={(value) => apply(value)}
            onBibliography={bibliography}
            onReturn={(t) => locateRecord(t, true)}
            onLocate={() => current && go(current.id, true)}
            onClear={() => select()}
            onApply={(text) => apply(text, true)}
          />
        </div>
        {tab === 'records' && (
          <Records
            key={String(showDrafts)}
            drafts={drafts.items}
            showDrafts={showDrafts}
            onWrite={write}
            onDelete={(t) => {
              drafts.remove(t);
              refreshDrafts(drafts.revision);
            }}
            resume={(clear) => {
              if (clear) select();
              side();
            }}
            discussions={discussions}
            book={book}
            locate={locateRecord}
            restore={restore}
          />
        )}
        {tab === 'notes' && (
          <section className="notes">
            <button className="outline-btn" disabled={!selection} onClick={annotate}>
              <Plus />
              为选文添加笔记
            </button>
            {!notes.length ? (
              <div className="empty">
                <MessageSquareText />
                <strong>还没有笔记</strong>
                <p>点选正文，记录想法和待修改的问题。</p>
              </div>
            ) : (
              notes.map((n, i) => (
                <section key={i} className="note">
                  <button onClick={() => locateNote(n)}>“{n.quote}”</button>
                  <p>{n.body}</p>
                  <button
                    title="删除笔记"
                    onClick={() => {
                      if (confirm('删除这条笔记？')) setNotes(notes.filter((_, j) => j !== i));
                    }}
                  >
                    <Trash2 />
                  </button>
                </section>
              ))
            )}
            <p className="hint">笔记不写入论文。可下载纯文本，或保存私人工作稿以便继续修改。</p>
            {!!notes.length && (
              <button
                onClick={() =>
                  download(
                    notes.map((n) => '“' + n.quote + '”\n' + n.body).join('\n\n'),
                    title + '_笔记.txt',
                  )
                }
              >
                <ArrowDownToLine />
                下载笔记
              </button>
            )}
          </section>
        )}
      </aside>
      {modal === 'quick' && selection && (
        <QuickAssistant
          target={selection}
          range={textRange}
          discussions={discussions}
          sample={sampleProposal}
          model={model}
          initial={action}
          close={() => setModal(null)}
          setup={() => setModal(profile.enabled && !profile.user ? 'projects' : 'settings')}
          full={() => {
            setModal(null);
            side();
          }}
          apply={(text) => apply(text, true)}
          write={transferSuggestion}
        />
      )}
      {modal === 'lookup' && (
        <SourceLookup
          number={lookup?.number}
          passage={lookup?.passage}
          library={discussions.library}
          target={selection}
          onCite={(value) => apply(value)}
          onLibrary={() => setModal('library')}
          close={() => setModal(null)}
        />
      )}
      {modal === 'library' && (
        <Library
          discussions={discussions}
          target={selection}
          blocks={book.blocks}
          onCite={(value) => apply(value)}
          onBibliography={bibliography}
          preview={false}
          close={() => setModal(null)}
        />
      )}
      {modal === 'resume' && (
        <Resume
          items={items}
          onPick={pickResume}
          initialFilter={resumeFilter}
          close={() => setModal(null)}
        />
      )}
      {modal === 'projects' && (
        <Projects
          account={profile}
          setAccount={setProfile}
          queue={queue}
          prepare={prepare}
          capture={capture}
          currentSession={liveSession()}
          resume={resume}
          sample={() => {
            setModal(null);
            sample();
          }}
          open={show}
          local={() => {
            setModal(null);
            open();
          }}
          create={() => setModal('new')}
          reset={reset}
          close={() => setModal(null)}
        />
      )}
      {modal === 'new' && (
        <NewPaper user={profile.user} prepare={prepare} open={show} close={() => setModal(null)} />
      )}
      {modal === 'insert' && (
        <AddText
          block={book.get(insertAt)}
          offset={insertOffset.current}
          relocated={pendingText()?.relocated}
          value={composition?.value ?? ''}
          change={(value) =>
            setComposition(
              value
                ? {
                    id: insertAt,
                    value,
                    offset: insertOffset.current,
                    relocated: pendingText()?.relocated,
                  }
                : undefined,
            )
          }
          close={() => setModal(null)}
          insert={insertText}
          status={status}
        />
      )}
      {modal === 'writer' && selection && (
        <Writer
          target={selection}
          drafts={drafts}
          blocks={book.blocks}
          size={size}
          spacing={spacing}
          keep={keepDraft}
          cloudState={status}
          close={finishWriting}
          move={(t) => setSelection(t)}
          commit={commitWriting}
        />
      )}
      {modal === 'edit' && selection && current?.cell && (
        <EditDialog
          target={selection}
          initial={selection.original}
          title="编辑选文"
          action="应用修改"
          close={() => setModal(null)}
          commit={apply}
        />
      )}
      {modal === 'note' && selection && (
        <Dialog title="添加笔记" close={() => setModal(null)}>
          <div className="edit-body">
            <blockquote>{displayText(selection)}</blockquote>
            <textarea
              autoFocus
              placeholder="记下想法…"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={4}
              maxLength={4000}
            />
            <div className="dialog-actions">
              <button
                className="main-btn"
                disabled={!note.trim()}
                onClick={() => {
                  setNotes([
                    ...notes,
                    {
                      id: selection.block.id,
                      quote: displayText(selection),
                      body: note,
                      target: selection,
                    },
                  ]);
                  setModal(null);
                  side('notes');
                }}
              >
                <Check />
                保存笔记
              </button>
            </div>
          </div>
        </Dialog>
      )}
      {modal === 'preferences' && (
        <Dialog title="阅读设置" close={() => setModal(null)}>
          <div className="edit-body">
            {isWord ? (
              <>
                <div className="setting">
                  页面缩放
                  <button title="调小" onClick={() => scaleWord(-1)}>
                    <Minus />
                  </button>
                  <span>{wordZoom ? Math.round(wordZoom * 100) + '%' : '适应宽度'}</span>
                  <button title="调大" onClick={() => scaleWord(1)}>
                    <Plus />
                  </button>
                </div>
                <div className="setting">
                  <button
                    aria-pressed={wordZoom === 0}
                    onClick={() => {
                      remember();
                      setWordZoom(0);
                    }}
                  >
                    适应宽度
                  </button>
                  {[1, 1.25, 1.5].map((z) => (
                    <button
                      key={z}
                      aria-pressed={z === wordZoom}
                      onClick={() => {
                        remember();
                        setWordZoom(z);
                      }}
                    >
                      {Math.round(z * 100)}%
                    </button>
                  ))}
                </div>
                <p className="hint">
                  缩放整页会保留原稿字号和行距。设备缺少原字体时会使用替代字体，分页可能有差异。
                </p>
              </>
            ) : (
              <>
                <div className="setting">
                  正文字号
                  <button
                    title="调小"
                    disabled={size <= 14}
                    onClick={() => {
                      remember();
                      setSize(size - 1);
                    }}
                  >
                    <Minus />
                  </button>
                  {size}
                  <button
                    title="调大"
                    disabled={size >= 26}
                    onClick={() => {
                      remember();
                      setSize(size + 1);
                    }}
                  >
                    <Plus />
                  </button>
                </div>
                <label className="setting">
                  行距
                  <input
                    type="range"
                    min="1.4"
                    max="2.5"
                    step=".05"
                    value={spacing}
                    onChange={(e) => {
                      remember();
                      setSpacing(Number(e.target.value));
                    }}
                  />
                </label>
                <p className="hint">仅调整屏幕上的阅读效果，保留原文件排版。</p>
              </>
            )}
          </div>
        </Dialog>
      )}
      {modal === 'settings' && (
        <Dialog title="模型与隐私" close={() => setModal(null)}>
          <div className="edit-body">
            {profile.site?.hosted && (
              <p>
                项目文件保存在平台服务器上。发送或让 AI
                检索时，平台将按当前账号记录模型用量。普通编辑和同步不会调用模型。
              </p>
            )}
            {model ? (
              <p>
                当前模型为 <b>{model}</b>。点击发送或「让 AI 检索」时请求模型服务。
              </p>
            ) : (
              <>
                <p>
                  {profile.enabled && !profile.user
                    ? '登录后可使用服务器配置的模型。'
                    : '尚未连接模型。'}
                  可直接改稿、写笔记或手写建议。
                </p>
                <p>
                  {location.protocol === 'file:'
                    ? '这是离线单文件版，已禁用联网。要连接 AI，请使用完整服务版。'
                    : profile.site?.hosted
                      ? '模型权限由平台账号管理，请联系平台管理员。'
                      : '如需 AI，在部署目录的 .env 中填写兼容 Chat Completions 的服务地址、模型名与密钥，重启服务。详见 .env.example。'}
                </p>
              </>
            )}
            <p>
              原稿在浏览器处理。点击发送会提交本次选文、要求、当前候选、勾选的前后文和所选对话最近四轮问答。附上写作草稿时，本轮用这份草稿作为候选。识别出的公式与引用以标记代替。
            </p>
            <p>
              开启自动检索时，会根据问题和选文匹配当前稿的文献，最多随本次发送 3
              段摘录及其文件名和位置。手动勾选时只发所选片段。可在助手中预览或关闭自动检索。点「让 AI
              检索」会另调用一次模型，用问题和选文生成检索词。
            </p>
            <p>
              字号与行距保存在本机。
              {queue
                ? '当前项目的原稿、改动、草稿、笔记、对话、文献文本和阅读位置自动同步到服务器，服务管理员可以读取。退出前请确认已同步。'
                : '当前稿仅在本机处理。退出、刷新或切换文稿前，请保存私人工作稿。'}
            </p>
            {!demo && (
              <button className="outline-btn" onClick={sample}>
                打开示例稿
              </button>
            )}
          </div>
        </Dialog>
      )}
      {modal === 'export' && (
        <Dialog title="导出副本" close={() => setModal(null)}>
          <div className="edit-body">
            <p className="hint">
              只导出已应用的修改，原文件保持不变。写作草稿、未采纳的建议、对话、文献库和笔记均不会写入论文。
            </p>
            <button
              className="export-summary"
              onClick={() => {
                setModal(null);
                side('records');
              }}
            >
              <History />
              查看本次改稿记录
              <ChevronRight />
            </button>
            <button className="export-option" onClick={() => exportCopy(false)}>
              <FileText />
              下载 {isWord ? 'Word' : 'LaTeX'} 副本
              <ChevronRight />
            </button>
            {isWord && (
              <button className="export-option" onClick={() => exportCopy(true)}>
                <PencilLine />
                下载带修订标记的 Word 副本
                <ChevronRight />
              </button>
            )}
            {isWord && book.blocks.some((b) => b.format || (b.cell && b.cell.table < 0)) && (
              <p className="hint">带修订的副本会标记文字增删。格式调整和新建表格直接写入副本。</p>
            )}
            {typeof navigator.share === 'function' && (
              <button
                className="export-option"
                onClick={async () => {
                  try {
                    const file = new File(
                      [Uint8Array.from(book.export()).buffer],
                      title + '_副本.' + book.file.format,
                      {
                        type: isWord
                          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                          : 'text/plain',
                      },
                    );
                    if (!navigator.canShare?.({ files: [file] }))
                      throw Error('本浏览器不支持分享此文件，请先下载。');
                    await navigator.share({ files: [file] });
                    setModal(null);
                  } catch (e) {
                    if (!(e instanceof DOMException && e.name === 'AbortError'))
                      setProblem(errorText(e));
                  }
                }}
              >
                <Share2 />
                分享副本
                <ChevronRight />
              </button>
            )}
            <div className="private-save">
              <button className="export-option" onClick={savePrivateCopy}>
                <LockKeyhole />
                保存私人工作稿
                <ChevronRight />
              </button>
              <p>
                下次用「导入论文」载入 .paperalong
                文件，继续上次的进度。含原件、修改、笔记、对话、写作草稿和文献提取的文字。重开后需重新勾选摘录。文件未加密，请勿作为论文发送。
              </p>
            </div>
          </div>
        </Dialog>
      )}
      {saving && (
        <Dialog title="正在处理文档" close={() => {}}>
          <div className="edit-body">正在检查正文和受保护对象…</div>
        </Dialog>
      )}
      {problem && (
        <Dialog title="无法完成操作" close={() => setProblem('')}>
          <div className="edit-body">{problem}</div>
        </Dialog>
      )}
      {warning && !modal && (
        <button className="sync-warning" onClick={() => setModal('projects')}>
          <CloudAlert />
          {status} · 查看项目
        </button>
      )}
      {message && (
        <div role="status" className="toast">
          {message}
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
