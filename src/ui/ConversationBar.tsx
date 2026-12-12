import { useState } from 'react';
import { BookMarked, ChevronDown, MessagesSquare, PencilLine, Plus, Trash2 } from 'lucide-react';
import type { Discussions } from '../workspace/discussions';
import { Dialog } from './shared';

export function ConversationBar({
  discussions,
  openLibrary,
}: {
  discussions: Discussions;
  openLibrary: () => void;
}) {
  const { current, rooms, library } = discussions;
  const [name, setName] = useState<string>();
  return (
    <div className="conversation-bar">
      <label className="room-picker">
        <MessagesSquare />
        <select
          aria-label="选择对话"
          title={current.name}
          value={current.id}
          onChange={(e) => discussions.select(rooms[e.target.selectedIndex])}
        >
          {rooms.map((room) => (
            <option key={room.id} value={room.id}>
              {room.name}
            </option>
          ))}
        </select>
        <ChevronDown />
      </label>
      <button title="管理对话" aria-label="管理对话" onClick={() => setName(current.name)}>
        <PencilLine />
      </button>
      <button title="新建对话" aria-label="新建对话" onClick={() => discussions.create()}>
        <Plus />
      </button>
      <button className="library-open" aria-label="参考文献" onClick={openLibrary}>
        <BookMarked />
        文献{library.length ? ' ' + library.length : ''}
      </button>
      {name !== undefined && (
        <Dialog title="管理对话" close={() => setName(undefined)}>
          <form
            className="edit-body room-editor"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              discussions.rename(current, name);
              setName(undefined);
            }}
          >
            <label>
              对话名称
              <input autoFocus maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <p className="hint">切换选文会沿用这个对话。新建对话可以单独讨论另一种思路。</p>
            <div className="dialog-actions">
              <button
                type="button"
                onClick={() => {
                  if (confirm('删除「' + current.name + '」以及其中的建议和草稿？已应用的修改会保留。'))
                    discussions.removeRoom(current);
                }}
              >
                <Trash2 />
                删除对话
              </button>
              <button className="main-btn" disabled={!name.trim()} type="submit">
                保存名称
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}
