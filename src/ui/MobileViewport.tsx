import { useLayoutEffect } from 'react';
import './viewport.css';

export function MobileViewport() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const viewport = window.visualViewport;
    let frame = 0;
    function sync() {
      frame = 0;
      // Both values are already in CSS pixels. Some keyboards shrink the
      // layout viewport, others only resize and pan the visual viewport.
      const height = viewport?.height || window.innerHeight;
      const top = Math.max(0, viewport?.offsetTop ?? 0);
      root.style.setProperty('--visual-height', height + 'px');
      root.style.setProperty('--visual-top', top + 'px');
      root.toggleAttribute('data-short-viewport', height <= 540);
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(sync);
    }
    sync();
    window.addEventListener('resize', schedule);
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
      root.style.removeProperty('--visual-height');
      root.style.removeProperty('--visual-top');
      root.removeAttribute('data-short-viewport');
    };
  }, []);
  return null;
}
