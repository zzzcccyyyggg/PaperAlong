import { useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import type { Discussion } from '../workspace/discussions';
import { Dialog } from './shared';

type Props = {
  draft: Discussion;
  close: () => void;
  disable: () => void;
  manual: () => void;
};

export function SearchPreview({ draft, close, disable, manual }: Props) {
  const [local] = useState(() => draft.autoClips());
  const [result, setResult] = useState<Awaited<ReturnType<Discussion['research']>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const task = useRef<AbortController>(undefined);
  useEffect(() => () => task.current?.abort(), []);
  const clips = result?.clips ?? local;
  async function search() {
    if (busy) return;
    task.current?.abort();
    const controller = new AbortController();
    task.current = controller;
    setError('');
    setBusy(true);
    try {
      setResult(await draft.research(controller.signal));
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '检索失败。');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  function attach() {
    try {
      result?.attach();
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : '请重新检索。');
    }
  }
  return (
    <Dialog title="自动检索预览" close={close}>
      <div className="edit-body citation-panel">
        {result ? (
          <>
            <p>
              <strong>AI 检索词</strong> · {result.query}
            </p>
            <p className="hint">
              {clips.length
                ? '点「附到本轮」替换本机匹配。摘录会在你发送提问时提交。'
                : '本稿文献中未找到匹配的片段。'}
              直接关闭会沿用原来的本机匹配。
            </p>
          </>
        ) : (
          <>
            <div className="ai-research">
              <button className="outline-btn" disabled={busy} onClick={search}>
                <Sparkles />
                {busy ? '正在检索…' : '让 AI 检索'}
              </button>
              <span className="hint">额外调用一次 API。只发送问题和选文来生成检索词，在本机查找。</span>
            </div>
            <p className="hint">
              {local.length
                ? '按本次问题和选文匹配。发送时会附上以下摘录、文件名和位置。'
                : '本机没有匹配的片段，本轮不会附上文献。'}
            </p>
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {clips.map(({ source, part }, i) => (
          <section className="matched-part" key={i}>
            <strong>
              {source.title} · {part.location}
            </strong>
            <p>{part.text}</p>
          </section>
        ))}
        <div className="dialog-actions">
          {result ? (
            <>
              <button
                onClick={() => {
                  setError('');
                  setResult(undefined);
                }}
              >
                返回本机匹配
              </button>
              <button className="main-btn" disabled={!clips.length} onClick={attach}>
                附到本轮
              </button>
            </>
          ) : (
            <>
              <button onClick={disable}>关闭自动检索</button>
              <button className="main-btn" onClick={manual}>
                手动选择
              </button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}
