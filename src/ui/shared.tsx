import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { diffChars } from 'diff';

export function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return createPortal(
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      aria-label={title}
    >
      <div className="dialog-head">
        <strong>{title}</strong>
        <button onClick={close} aria-label="关闭">
          <X />
        </button>
      </div>
      {children}
    </dialog>,
    document.body,
  );
}
export function Comparison({ before, after }: { before: string; after: string }) {
  const changes = diffChars(before, after, { maxEditLength: 1200 });
  return (
    <div className="difference">
      {changes ? (
        changes.map((c, i) =>
          c.added ? (
            <ins key={i}>{c.value}</ins>
          ) : c.removed ? (
            <del key={i}>{c.value}</del>
          ) : (
            <span key={i}>{c.value}</span>
          ),
        )
      ) : (
        <>
          <del>{before}</del> <ins>{after}</ins>
        </>
      )}
    </div>
  );
}
export function download(data: BlobPart, name: string) {
  const url = URL.createObjectURL(
    new Blob([data], {
      type: name.endsWith('.paperalong')
        ? 'application/octet-stream'
        : name.endsWith('.docx')
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : 'text/plain;charset=utf-8',
    }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
