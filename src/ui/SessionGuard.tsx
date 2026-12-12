import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { createPortal } from 'react-dom';
import { version } from '../../package.json';
import { LockKeyhole, X } from 'lucide-react';
import { account, type Account } from '../workspace/projects';
import { sessionRejected, sessionRestored } from '../workspace/identity';
import './session-guard.css';

// Keep the editor mounted while locked, including unfinished text in a dialog.
// Tabs can request revalidation but never provide the identity that unlocks it.
export function SessionGuard({
  profile,
  update,
}: {
  profile: Account;
  update: Dispatch<SetStateAction<Account>>;
}) {
  const hosted = profile.site?.hosted;
  const owner = hosted ? profile.user?.username : undefined;
  const dialog = useRef<HTMLDialogElement>(null);
  const [dismissed, dismiss] = useState('');
  const [locked, lock] = useState(false);
  const [error, report] = useState('');
  const request = useRef(0);
  const check = useCallback(async () => {
    if (!owner) return;
    const id = ++request.current;
    try {
      const next = await account();
      if (id !== request.current) return;
      if (!next.site?.hosted || next.user?.username !== owner) {
        report(next.user ? '此浏览器已切换账号。' : '平台登录已失效。');
        lock(true);
        return;
      }
      update((previous) => (previous.user?.username === owner ? next : previous));
      lock(false);
    } catch {
      if (id === request.current) {
        report('暂时无法验证账号，请检查网络后重试。');
        lock(true);
      }
    }
  }, [owner, update]);

  useEffect(() => {
    if (!hosted) return;
    const channel =
      typeof BroadcastChannel === 'function' ? new BroadcastChannel('paperalong.session') : undefined;
    channel?.postMessage('check');
    if (!owner) {
      lock(false);
      return () => channel?.close();
    }
    function denied(e: Event) {
      if ((e as CustomEvent).detail !== owner) return;
      ++request.current;
      report('登录状态已变化。');
      lock(true);
    }
    const visible = () => {
      if (!document.hidden) void check();
    };
    const ticker = window.setInterval(visible, 60000);
    channel?.addEventListener('message', check);
    window.addEventListener('focus', check);
    window.addEventListener('online', check);
    window.addEventListener('pageshow', check);
    window.addEventListener(sessionRejected, denied);
    document.addEventListener('visibilitychange', visible);
    return () => {
      ++request.current;
      clearInterval(ticker);
      channel?.close();
      window.removeEventListener('focus', check);
      window.removeEventListener('online', check);
      window.removeEventListener('pageshow', check);
      window.removeEventListener(sessionRejected, denied);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [hosted, owner, check]);

  useLayoutEffect(() => {
    const el = dialog.current;
    if (!owner || !locked || !el) return;
    document.body.dataset.sessionLocked = 'true';
    el.showModal();
    return () => {
      el.close();
      delete document.body.dataset.sessionLocked;
      window.dispatchEvent(new Event(sessionRestored));
    };
  }, [locked, owner]);
  if (
    hosted &&
    !locked &&
    profile.version &&
    profile.version !== version &&
    dismissed !== profile.version
  )
    return (
      <aside className="service-update" role="status">
        工作台已更新，请保存后刷新页面。
        <button aria-label="稍后刷新" onClick={() => dismiss(profile.version!)}>
          <X />
        </button>
      </aside>
    );
  if (!owner || !locked) return null;
  return createPortal(
    <dialog
      ref={dialog}
      className="session-guard"
      aria-label="工作台已锁定"
      onCancel={(e) => e.preventDefault()}
    >
      <div className="edit-body">
        <LockKeyhole />
        <h2>工作台已锁定</h2>
        <p role="status">{error}已暂停同步。未保存的内容仍留在此标签页，请勿刷新或关闭。</p>
        <p>请在新标签页登录原账号，然后回到这里继续写作。</p>
        <div>
          <a
            className="main-btn site-login"
            href="/api/auth/start"
            target="_blank"
            rel="noopener noreferrer"
          >
            登录原账号
          </a>
          <button className="outline-btn" onClick={check}>
            重新检查
          </button>
        </div>
        <a className="switch-account" href="/" target="_blank" rel="noopener noreferrer">
          在新标签页打开当前账号的项目
        </a>
      </div>
    </dialog>,
    document.body,
  );
}
