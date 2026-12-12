import { TriangleAlert } from 'lucide-react';
import { numberChange } from '../document/context';

export function NumberCheck({ before, after }: { before: string; after: string }) {
  const change = numberChange(before, after);
  if (!change) return null;
  return (
    <div className="number-check" role="status">
      <strong>
        <TriangleAlert />
        数字或比较符号有变化，请核对
      </strong>
      <div>原文　{change.before.join('，') || '无'}</div>
      <div>改后　{change.after.join('，') || '无'}</div>
    </div>
  );
}
