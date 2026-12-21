import { useCallback, useEffect, useRef } from 'react';

/**
 * A ref for an element; calls `onSeen` once when any of it is first on the
 * screen. An element that is hidden, scrolled out of view or in a background
 * tab hasn't been seen. Chromium doesn't tell a background tab anything, but
 * not every browser is known to wait, so this checks.
 */
export function useSeen<T extends Element>(onSeen: (element: T) => void) {
  const latest = useRef(onSeen);
  useEffect(() => {
    latest.current = onSeen;
  });
  return useCallback((element: T | null) => {
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (document.visibilityState === 'hidden' || !entries.some((entry) => entry.isIntersecting)) return;
      stop();
      latest.current(element);
    });
    // Observing afresh asks again, for what was already in view when the tab came back.
    const lookAgain = () => {
      observer.unobserve(element);
      observer.observe(element);
    };
    const stop = () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', lookAgain);
    };
    document.addEventListener('visibilitychange', lookAgain);
    observer.observe(element);
    return stop;
  }, []);
}
