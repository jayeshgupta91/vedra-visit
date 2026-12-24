/**
 * @file components/LoadMoreOnScroll.tsx
 * @module web/components
 *
 * The end of a paged list: loads the next page by itself shortly before the user scrolls to it.
 * It is a real button, so keyboard users, browsers without IntersectionObserver and a retry after
 * a failed page all work with a tap.
 */
import { useEffect, useRef } from 'react';
import { Button } from 'antd';

/** Props of {@link LoadMoreOnScroll}. */
export interface LoadMoreOnScrollProps {
  /** Button text. */
  label: string;
  /** The next page is loading. */
  loading: boolean;
  /** Don't load by scrolling now (a request is running or the last one failed); a tap still works. */
  paused: boolean;
  onLoadMore: () => void;
}

/** Loads the next page when it comes near the screen, or on a tap. */
export function LoadMoreOnScroll({ label, loading, paused, onLoadMore }: LoadMoreOnScrollProps) {
  const ref = useRef<HTMLDivElement>(null);
  // The latest callback, so a new function on each render does not restart the observer.
  const load = useRef(onLoadMore);
  useEffect(() => {
    load.current = onLoadMore;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el || paused || typeof IntersectionObserver === 'undefined') return;
    // Observing again after each page reports at once, so a short page that leaves the button on
    // screen loads the next one too.
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) load.current();
      },
      { rootMargin: '400px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [paused]);
  return (
    <div ref={ref}>
      <Button block size="large" style={{ minHeight: 48 }} loading={loading} onClick={onLoadMore}>
        {label}
      </Button>
    </div>
  );
}
