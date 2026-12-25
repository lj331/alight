import React, { useCallback, useEffect, useRef, useState } from "react";

interface OverlayScrollbarProps {
  children: React.ReactNode;
  className?: string;
  viewportClassName?: string;
  maxHeight?: number;
  viewportRef?: React.RefObject<HTMLDivElement | null>;
}

export const OverlayScrollbar: React.FC<OverlayScrollbarProps> = ({
  children,
  className = "",
  viewportClassName = "",
  maxHeight,
  viewportRef,
}) => {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const dragRef = useRef<{ startY: number; startTop: number } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const [thumbHeight, setThumbHeight] = useState(0);
  const [thumbTop, setThumbTop] = useState(0);
  const [visible, setVisible] = useState(false);
  const [dragging, setDragging] = useState(false);

  const setMergedRef = useCallback(
    (el: HTMLDivElement | null) => {
      innerRef.current = el;
      if (viewportRef) {
        viewportRef.current = el;
      }
    },
    [viewportRef]
  );

  const syncThumb = useCallback((flash = false) => {
    const vp = innerRef.current;
    const track = trackRef.current;
    if (!vp || !track) return;

    const { scrollHeight, clientHeight, scrollTop } = vp;
    if (scrollHeight <= clientHeight + 1) {
      setThumbHeight(0);
      setVisible(false);
      return;
    }

    const trackHeight = track.clientHeight || Math.max(clientHeight - 12, 0);
    const ratio = clientHeight / scrollHeight;
    const nextHeight = Math.max(24, Math.round(trackHeight * ratio));
    const maxThumbTop = Math.max(0, trackHeight - nextHeight);
    const maxScrollTop = Math.max(1, scrollHeight - clientHeight);
    const nextTop = Math.round((scrollTop / maxScrollTop) * maxThumbTop);

    setThumbHeight(nextHeight);
    setThumbTop(nextTop);

    if (flash) {
      setVisible(true);
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
      hideTimerRef.current = window.setTimeout(() => {
        if (!dragRef.current) {
          setVisible(false);
        }
      }, 850);
    }
  }, []);

  useEffect(() => {
    const vp = innerRef.current;
    if (!vp || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => syncThumb(false));
    ro.observe(vp);
    if (vp.firstElementChild) {
      ro.observe(vp.firstElementChild);
    }
    return () => {
      ro.disconnect();
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
      if (dragCleanupRef.current) {
        dragCleanupRef.current();
        dragCleanupRef.current = null;
      }
    };
  }, [syncThumb]);

  useEffect(() => {
    syncThumb(false);
  }, [children, syncThumb]);

  const handleThumbPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const vp = innerRef.current;
    if (!vp) return;
    dragRef.current = { startY: e.clientY, startTop: vp.scrollTop };
    setDragging(true);
    setVisible(true);

    const onMove = (ev: PointerEvent) => {
      const st = dragRef.current;
      const track = trackRef.current;
      if (!st || !vp || !track) return;
      const trackH = track.clientHeight || 1;
      const maxScroll = Math.max(0, vp.scrollHeight - vp.clientHeight);
      const ratio = trackH / Math.max(1, vp.scrollHeight);
      const delta = (ev.clientY - st.startY) / Math.max(0.05, ratio);
      vp.scrollTop = Math.max(0, Math.min(maxScroll, st.startTop + delta));
    };

    const onUp = () => {
      dragRef.current = null;
      setDragging(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      dragCleanupRef.current = null;
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
      hideTimerRef.current = window.setTimeout(() => setVisible(false), 850);
    };

    const cleanup = () => {
      dragRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    dragCleanupRef.current = cleanup;

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div className={`scroll-shell ${className}`} style={maxHeight ? { maxHeight } : undefined}>
      <div
        ref={setMergedRef}
        className={`scroll-viewport ${viewportClassName}`}
        style={maxHeight ? { maxHeight } : undefined}
        onScroll={() => syncThumb(true)}
      >
        {children}
      </div>
      <div ref={trackRef} className="overlay-scrollbar" aria-hidden="true">
        {thumbHeight > 0 && (
          <div
            className={`overlay-thumb ${visible ? "is-visible" : ""} ${dragging ? "is-dragging" : ""}`}
            style={{
              height: `${thumbHeight}px`,
              transform: `translateY(${thumbTop}px)`,
            }}
            onPointerDown={handleThumbPointerDown}
          />
        )}
      </div>
    </div>
  );
};
