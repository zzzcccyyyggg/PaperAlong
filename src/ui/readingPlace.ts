import type { Place } from '../workspace/session';

// Store a paragraph and a proportion through it. Pixel offsets drift between a
// typeset desktop page and a narrow screen, or after changing the font size.
export function readingPlace(area: HTMLElement): Place | undefined {
  if (area.scrollTop <= 2) return;
  const limit = area.getBoundingClientRect().top + 32;
  const lines = area.querySelectorAll<HTMLElement>('.paper [data-block]');
  for (let index = 0; index < lines.length; index++) {
    const { top, bottom, height } = lines[index].getBoundingClientRect();
    if (bottom > limit && height > 0) return { index, fraction: Math.max(0, (limit - top) / height) };
  }
}
export function restorePlace(area: HTMLElement, place?: Place) {
  if (!place) {
    area.scrollTop = 0;
    return;
  }
  const line = area.querySelectorAll<HTMLElement>('.paper [data-block]')[place.index];
  if (!line) return;
  const { top, height } = line.getBoundingClientRect();
  area.scrollTop += top - area.getBoundingClientRect().top - 32 + place.fraction * height;
}
