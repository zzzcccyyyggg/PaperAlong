import { useMemo, useState } from 'react';
import { useWritingPad, HistoryButtons, WritingPanel, WritingTools } from './WritingPad';
import { manuscriptField } from './paste';
import { WritingHistory } from './writingHistory';
import { ArrowLeft, Check, FilePlus2, Plus } from 'lucide-react';
import { createDocument } from '../document/create';
import { Manuscript, displayText, targetFor, type Block } from '../document/model';
import { Discussions } from '../workspace/discussions';
import { createProject, type User } from '../workspace/projects';
import type { Session } from '../workspace/session';
import type { OpenDocument } from './Projects';
import { Dialog } from './shared';

export function NewPaper({
  user,
  prepare,
  open,
  close,
}: {
  user?: User | null;
  prepare: () => Promise<boolean>;
  open: OpenDocument;
  close: () => void;
}) {
  const [format, setFormat] = useState<'docx' | 'tex'>('docx');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [cloud, setCloud] = useState(!!user);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function start() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const book = new Manuscript(await createDocument(title, format, text));
      if (book.blocks.length === 1) {
        const heading = book.blocks[0];
        book.replaceRange(heading, heading.text.length, heading, heading.text.length, '\n');
        book.beginSession();
      }
      const session: Session = {
        book,
        discussions: new Discussions(),
        notes: [],
        selection: book.blocks.at(-1)!.text ? targetFor(book.blocks.at(-1)!) : undefined,
      };
      if (!(await prepare())) return;
      if (user && cloud) {
        const result = await createProject(user.username, title.trim(), session);
        open(result.session, result.binding, true);
      } else open(session, undefined, true);
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败，请重试。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title="新建论文"
      close={() => {
        if (!busy) close();
      }}
    >
      <form
        className="projects"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <fieldset disabled={busy}>
          <div className="switch new-format">
            {(['docx', 'tex'] as const).map((f) => (
              <button type="button" key={f} onClick={() => setFormat(f)} aria-pressed={format === f}>
                {f === 'docx' ? 'Word' : 'LaTeX'}
              </button>
            ))}
          </div>
          <label>
            论文标题
            <input
              required
              maxLength={100}
              {...manuscriptField(setTitle)}
              autoFocus
              value={title}
              placeholder="输入标题，之后可以修改"
            />
          </label>
          <label>
            正文（可选）
            <textarea
              {...manuscriptField(setText)}
              rows={5}
              value={text}
              maxLength={32000}
              placeholder="可以直接开始，也可以粘贴已有内容。"
            />
          </label>
          {user ? (
            <label className="cloud-choice">
              <input type="checkbox" checked={cloud} onChange={(e) => setCloud(e.target.checked)} />
              保存到 {user.displayName ?? user.username} 的云端项目，自动同步
            </label>
          ) : (
            <p className="hint">在本机创建，离开前请下载工作稿。</p>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="project-buttons">
            <button className="main-btn" disabled={!title.trim()}>
              <FilePlus2 />
              {busy ? '创建中…' : '开始写作'}
            </button>
          </div>
        </fieldset>
      </form>
    </Dialog>
  );
}

export function AddText({
  block,
  offset,
  relocated,
  value,
  change,
  close,
  insert,
  status,
}: {
  block: Block;
  offset?: number;
  relocated?: boolean;
  value: string;
  change: (value: string) => void;
  close: () => void;
  insert: (again: boolean) => void;
  status?: string;
}) {
  const [error, setError] = useState('');
  const start = useMemo(() => {
    const at = { value, start: value.length, end: value.length };
    return { ...at, history: new WritingHistory(at) };
  }, [block]);
  const pad = useWritingPad(start, (area) => {
    if (area.value !== value) change(area.value);
    setError('');
  });
  const count = pad.value.split(/[\r\n\u2028\u2029]+/u).filter((s) => s.trim()).length;
  const enabled = !pad.inIME && count > 0;
  function apply(again = false) {
    if (!enabled || pad.composing.current) return;
    try {
      insert(again);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '请检查输入。');
    }
  }
  return (
    <WritingPanel name="打草稿" pad={pad} close={close} apply={() => apply()}>
      <header className="writer-head">
        <button disabled={pad.inIME} onClick={close}>
          <ArrowLeft />
          收起
        </button>
        <strong>打草稿</strong>
        <HistoryButtons pad={pad} />
      </header>
      <div className="writer-meta">
        <span>{status || '收起后暂存在本页'}</span>
        <span className="writer-count">{Array.from(pad.value).length} 字</span>
      </div>
      <div className="writer-field">
        <p className={'writer-surround writer-previous' + (relocated ? ' writer-relocated' : '')}>
          <b>{relocated ? '原插入位置已变化，请确认新位置' : '插入位置'}</b>
          {displayText(targetFor(block, 0, offset)).slice(-90)}
          <strong>│</strong>
          {offset != null && displayText(targetFor(block, offset)).slice(0, 40)}
        </p>
        <textarea {...pad.props} aria-label="草稿内容" placeholder="写下你的想法…" maxLength={32000} />
      </div>
      {error && (
        <div role="alert" className="writer-warning">
          {error}
        </div>
      )}
      <WritingTools pad={pad} />
      <footer className="writer-actions writer-add">
        <button disabled={!enabled} onMouseDown={(e) => e.preventDefault()} onClick={() => apply(true)}>
          <Plus />
          添加并继续
        </button>
        <button disabled={!enabled} className="main-btn" onClick={() => apply()}>
          <Check />
          添加到正文
        </button>
      </footer>
    </WritingPanel>
  );
}
