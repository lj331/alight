import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./KiteTooltip.css";

interface KiteTooltipProps {
  text: string | null | undefined;
  children: React.ReactElement<{
    onMouseEnter?: React.MouseEventHandler;
    onMouseLeave?: React.MouseEventHandler;
    onFocus?: React.FocusEventHandler;
    onBlur?: React.FocusEventHandler;
  }>;
  delayMs?: number;
}

interface TipCoords {
  left: number;
  top: number;
  placeAbove: boolean;
}

export const KiteTooltip: React.FC<KiteTooltipProps> = ({
  text,
  children,
  delayMs = 240,
}) => {
  const timerRef = useRef<number | null>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const [coords, setCoords] = useState<TipCoords | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const hide = useCallback(() => {
    clearTimer();
    setCoords(null);
  }, [clearTimer]);

  const scheduleShow = useCallback(
    (el: HTMLElement | null) => {
      if (!text || !text.trim() || !el) return;
      anchorRef.current = el;
      clearTimer();
      timerRef.current = window.setTimeout(() => {
        const target = anchorRef.current;
        if (!target || !target.isConnected) return;
        const rect = target.getBoundingClientRect();
        const maxW = Math.min(440, window.innerWidth - 16);
        const placeAbove = rect.top > 56;
        const desiredLeft = Math.min(
          Math.max(8, rect.left),
          Math.max(8, window.innerWidth - maxW - 8)
        );
        const top = placeAbove ? rect.top - 7 : rect.bottom + 7;
        setCoords({ left: desiredLeft, top, placeAbove });
      }, delayMs);
    },
    [clearTimer, delayMs, text]
  );

  useEffect(() => {
    if (!coords) return;
    const onScrollOrResize = () => hide();
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [coords, hide]);

  useEffect(() => () => clearTimer(), [clearTimer]);

  if (!text || !text.trim()) {
    return children;
  }

  const origEnter = children.props.onMouseEnter;
  const origLeave = children.props.onMouseLeave;
  const origFocus = children.props.onFocus;
  const origBlur = children.props.onBlur;

  const cloned = React.cloneElement(children, {
    onMouseEnter: (e: React.MouseEvent) => {
      origEnter?.(e);
      scheduleShow(e.currentTarget as HTMLElement);
    },
    onMouseLeave: (e: React.MouseEvent) => {
      origLeave?.(e);
      hide();
    },
    onFocus: (e: React.FocusEvent) => {
      origFocus?.(e);
      scheduleShow(e.currentTarget as HTMLElement);
    },
    onBlur: (e: React.FocusEvent) => {
      origBlur?.(e);
      hide();
    },
  });

  return (
    <>
      {cloned}
      {coords &&
        createPortal(
          <div
            className={`kite-tooltip ${coords.placeAbove ? "is-above" : "is-below"}`}
            role="tooltip"
            style={{
              left: `${coords.left}px`,
              top: `${coords.top}px`,
            }}
          >
            {text}
          </div>,
          document.body
        )}
    </>
  );
};
