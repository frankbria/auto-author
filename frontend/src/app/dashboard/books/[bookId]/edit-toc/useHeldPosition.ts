import { useCallback, useEffect, useRef } from 'react';

/**
 * Keeps an element at the same height on the screen after the page around it is
 * reordered, so a second press in the same spot lands on the same button (#1439).
 *
 * The page scrolls by the distance the element moved. Where there is no room to
 * scroll, at the ends of the page or on a short one, the spacers make some. They
 * shrink again only by what is out of sight, so nothing ever jumps: put `top`
 * above the page's content and `bottom` below it.
 */
export function useHeldPosition() {
  const top = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const trim = useCallback(() => {
    if (!top.current || !bottom.current) return;
    const page = document.documentElement;
    const above = Math.min(top.current.offsetHeight, window.scrollY);
    if (above > 0) {
      // Worked out first: at the bottom, a shorter page scrolls up by itself (#1445).
      const target = window.scrollY - above;
      top.current.style.height = `${top.current.offsetHeight - above}px`;
      window.scrollTo({ top: target, behavior: 'instant' });
    }
    const below = Math.min(bottom.current.offsetHeight, page.scrollHeight - page.clientHeight - window.scrollY);
    if (below > 0) bottom.current.style.height = `${bottom.current.offsetHeight - below}px`;
  }, []);

  useEffect(() => {
    // Not while a finger is still scrolling. A browser without this event keeps the space.
    window.addEventListener('scrollend', trim);
    return () => window.removeEventListener('scrollend', trim);
  }, [trim]);

  /** Puts `element` back at `y` from the top of the screen. */
  const hold = useCallback((element: HTMLElement, y: number) => {
    const moved = element.getBoundingClientRect().top - y;
    if (!top.current || !bottom.current || Math.abs(moved) < 0.5) return;
    if (moved < 0) {
      top.current.style.height = `${top.current.offsetHeight - moved}px`;
    } else {
      // A page shorter than the screen takes up to a screen of space before it scrolls at all.
      bottom.current.style.height = `${bottom.current.offsetHeight + moved + document.documentElement.clientHeight}px`;
      window.scrollBy({ top: moved, behavior: 'instant' });
    }
    trim();
  }, [trim]);

  return { top, bottom, hold };
}
