import { useState } from 'react';
import { Check, FilePlus2, Plus } from 'lucide-react';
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
      const session: Session = {
        book,
        discussions: new Discussions(),
        notes: [],
        selection: targetFor(book.blocks.at(-1)!),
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
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="输入标题，之后可以修改"
            />
          </label>
          <label>
            正文（可选）
            <textarea
              rows={5}
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={32000}
              placeholder="可以直接开始，也可以粘贴已有内容。每行生成一段。"
            />
          </label>
          {user ? (
            <label className="cloud-choice">
              <input type="checkbox" checked={cloud} onChange={(e) => setCloud(e.target.checked)} />
              保存到 {user.username} 的云端项目，自动同步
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
  value,
  change,
  close,
  insert,
  status,
}: {
  block: Block;
  value: string;
  change: (value: string) => void;
  close: () => void;
  insert: (again: boolean) => void;
  status?: string;
}) {
  const [error, setError] = useState('');
  function apply(again = false) {
    try {
      insert(again);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '请检查输入。');
    }
  }
  return (
    <Dialog title="新增段落" close={close}>
      <div className="projects add-text">
        <blockquote>{displayText(targetFor(block)).slice(-110)}</blockquote>
        <textarea
          aria-label="新段落正文"
          placeholder="接着写下去，换行可添加多段…"
          rows={9}
          autoFocus
          maxLength={32000}
          value={value}
          onChange={(e) => {
            change(e.target.value);
            setError('');
          }}
          onKeyDown={(e) => {
            if (
              !e.nativeEvent.isComposing &&
              (e.metaKey || e.ctrlKey) &&
              e.key === 'Enter' &&
              value.trim()
            )
              apply();
          }}
        />
        <small>
          {status || '关闭后暂存在本页'} ·{' '}
          {
            value
              .trim()
              .split(/\n/)
              .filter((s) => s.trim()).length
          }{' '}
          段 · {value.length} 字
        </small>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="project-buttons">
          <button onClick={close}>收起</button>
          <button disabled={!value.trim()} className="outline-btn" onClick={() => apply(true)}>
            <Plus />
            添加并继续
          </button>
          <button disabled={!value.trim()} className="main-btn" onClick={() => apply()}>
            <Check />
            添加到正文
          </button>
        </div>
      </div>
    </Dialog>
  );
}
