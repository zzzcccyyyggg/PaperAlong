import { useState } from 'react';
import { CloudUpload, FileText } from 'lucide-react';
import { createProject, type User } from '../workspace/projects';
import { isPackage, type Session } from '../workspace/session';
import type { OpenDocument } from './Projects';
import { Dialog } from './shared';

export type ImportCandidate = { fileName: string; session: Session; user: User };

type Props = {
  candidate: ImportCandidate;
  open: OpenDocument;
  local: () => void;
  close: () => void;
};

// A file selection only authorizes local parsing. Keep the parsed copy available
// for offline editing even if the user cancels upload or has run out of quota.
export function ImportPaper({ candidate, open, local, close }: Props) {
  const { fileName, session, user } = candidate;
  const [name, setName] = useState(
    fileName
      .replace(/\.(?:docx|tex|paperalong)$/i, '')
      .trim()
      .slice(0, 100)
      .toWellFormed() || '未命名论文',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    if (busy || !name.trim()) return;
    setBusy(true);
    setError('');
    try {
      const result = await createProject(user.username, name.trim(), session);
      open(result.session, result.binding);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请重试或仅在本机打开。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title="导入论文"
      close={() => {
        if (!busy) close();
      }}
    >
      <div className="projects import-paper">
        <fieldset disabled={busy}>
          <div className="import-file">
            <FileText aria-hidden="true" />
            <strong>{fileName}</strong>
            <span>{session.book.file.format === 'docx' ? 'Word' : 'LaTeX'}</span>
          </div>
          <label>
            项目名称
            <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
          </label>
          <p>
            保存到 {user.displayName || user.username} 的云端，手机和电脑都能接着写。同名项目不会被覆盖。
            {isPackage(fileName) && '工作稿中的修改、草稿、对话、笔记和文献摘录也会一起保存。'}
          </p>
          <p className="hint">服务管理员可访问云端数据。仅在本机打开不会上传文件。</p>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="project-buttons">
            <button className="outline-btn" onClick={local}>
              仅在本机打开
            </button>
            <button className="main-btn" disabled={!name.trim()} onClick={save}>
              <CloudUpload /> {busy ? '正在保存…' : '保存到云端'}
            </button>
          </div>
        </fieldset>
      </div>
    </Dialog>
  );
}
