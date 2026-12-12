import { diffChars } from 'diff';
import { checkCandidate, gapSeparator, type Target } from './model.ts';

type Piece = { before: string; after: string; change?: number };

// Split at every protected object first. Matching two similar phrases across
// a reference would otherwise let an individual choice move or drop the field.
export function suggestionPieces(target: Target, proposal: string): Piece[] {
  if (checkCandidate(target, proposal)) return [];
  const before = target.original.split(gapSeparator);
  const after = proposal.split(gapSeparator);
  const pieces: Piece[] = [];
  let change = 0;
  for (let i = 0; i < before.length; i++) {
    const changes = diffChars(before[i], after[i], { maxEditLength: 1200 });
    if (!changes) pieces.push({ before: before[i], after: after[i], change: change++ });
    else {
      let current: Piece | undefined;
      for (const item of changes) {
        if (!item.added && !item.removed) {
          pieces.push({ before: item.value, after: item.value });
          current = undefined;
        } else {
          if (!current) {
            current = { before: '', after: '', change: change++ };
            pieces.push(current);
          }
          current[item.added ? 'after' : 'before'] += item.value;
        }
      }
    }
    if (i < target.guards.length) {
      const marker = '⟦' + (i + 1) + '⟧';
      pieces.push({ before: marker, after: marker });
    }
  }
  return pieces;
}

export function combinePieces(pieces: Piece[], skipped: Set<number>): string {
  return pieces
    .map((p) => (p.change !== undefined && skipped.has(p.change) ? p.before : p.after))
    .join('');
}
