import { useCallback, useEffect, useRef } from 'react';

/**
 * A ref for an element; calls `onSeen` once when any of it is first on the
 * screen. An element that is hidden, scrolled out of view or in a background
 * tab hasn't been seen.
 */
export function useSeen<T extends Element>(onSeen: (element: T) => void) {
  const latest = useRef(onSeen);
  useEffect(() => {
    latest.current = onSeen;
  });
  return useCallback((element: T | null) => {
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      latest.current(element);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
}
