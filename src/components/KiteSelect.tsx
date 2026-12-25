import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isImeComposing } from "../core/keyboard";
import "./KiteSelect.css";

export interface KiteSelectOption {
  value: string;
  label: string;
}

export interface KiteSelectProps {
  value: string;
  options: KiteSelectOption[];
  onChange: (nextValue: string) => void;
  placeholder?: string;
  disabled?: boolean;
  size?: "sm" | "md";
  className?: string;
  style?: React.CSSProperties;
  ariaLabel?: string;
}

export const KiteSelect: React.FC<KiteSelectProps> = ({
  value,
  options,
  onChange,
  placeholder = "请选择…",
  disabled = false,
  size = "md",
  className = "",
  style,
  ariaLabel,
}) => {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(-1);
  const [menuPos, setMenuPos] = useState<{
    left: number;
    top: number;
    width: number;
    maxHeight: number;
    placement: "bottom" | "top";
  } | null>(null);

  const selectedIndex = useMemo(
    () => options.findIndex((o) => o.value === value),
    [options, value]
  );
  const selectedLabel = selectedIndex >= 0 ? options[selectedIndex].label : "";

  const computePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const gap = 5;
    const margin = 8;
    const preferredMax = 200;
    const spaceBelow = window.innerHeight - rect.bottom - margin - gap;
    const spaceAbove = rect.top - margin - gap;
    const estimatedH = Math.min(preferredMax, Math.max(44, options.length * 32 + 10));

    const openUp = spaceBelow < estimatedH && spaceAbove > spaceBelow;
    const maxHeight = Math.max(
      96,
      Math.min(preferredMax, openUp ? spaceAbove : spaceBelow)
    );
    const width = Math.max(rect.width, 116);
    const left = Math.min(
      Math.max(margin, rect.left),
      Math.max(margin, window.innerWidth - width - margin)
    );
    const top = openUp
      ? Math.max(margin, rect.top - gap - Math.min(estimatedH, maxHeight))
      : Math.min(window.innerHeight - margin - 40, rect.bottom + gap);

    setMenuPos({
      left,
      top,
      width,
      maxHeight,
      placement: openUp ? "top" : "bottom",
    });
  }, [options.length]);

  useLayoutEffect(() => {
    if (!open) return;
    computePosition();
    setHighlightIdx(selectedIndex >= 0 ? selectedIndex : options.length > 0 ? 0 : -1);
  }, [computePosition, open, options.length, selectedIndex]);

  const closeMenu = useCallback(() => {
    setOpen(false);
    setMenuPos(null);
  }, []);

  const commitOption = useCallback(
    (opt: KiteSelectOption) => {
      closeMenu();
      if (opt.value !== value) {
        onChange(opt.value);
      }
      requestAnimationFrame(() => triggerRef.current?.focus());
    },
    [closeMenu, onChange, value]
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      closeMenu();
    };
    const onResizeOrScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      closeMenu();
    };
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("resize", onResizeOrScroll);
    window.addEventListener("scroll", onResizeOrScroll, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("resize", onResizeOrScroll);
      window.removeEventListener("scroll", onResizeOrScroll, true);
    };
  }, [closeMenu, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        triggerRef.current?.focus();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        if (options.length > 0) {
          setHighlightIdx((prev) => (prev + 1) % options.length);
        }
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        if (options.length > 0) {
          setHighlightIdx((prev) => (prev - 1 + options.length) % options.length);
        }
        return;
      }
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        const opt = highlightIdx >= 0 ? options[highlightIdx] : undefined;
        if (opt) commitOption(opt);
        return;
      }
      if (e.key === "Tab") {
        closeMenu();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [closeMenu, commitOption, highlightIdx, open, options]);

  useEffect(() => {
    if (!open || highlightIdx < 0 || !menuRef.current) return;
    const item = menuRef.current.querySelector<HTMLButtonElement>(
      `[data-opt-idx="${highlightIdx}"]`
    );
    item?.scrollIntoView({ block: "nearest" });
  }, [highlightIdx, open]);

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || isImeComposing(e.nativeEvent)) return;
    if (!open && (e.key === "Enter" || e.key === " " || e.key === "ArrowDown")) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(true);
    }
  };

  return (
    <div
      className={`kite-select ${size === "sm" ? "is-sm" : "is-md"} ${className}`}
      style={style}
      data-kite-select="true"
    >
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        className={`kite-select-trigger ${open ? "is-open" : ""}`}
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => !prev);
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className={`kite-select-label ${!selectedLabel ? "is-placeholder" : ""}`}>
          {selectedLabel || placeholder}
        </span>
        <svg
          className={`kite-select-chevron ${open ? "is-open" : ""}`}
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      {open &&
        menuPos &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            data-kite-select="true"
            className={`kite-select-menu ${menuPos.placement === "top" ? "is-top" : ""}`}
            style={{
              left: `${menuPos.left}px`,
              top: `${menuPos.top}px`,
              width: `${menuPos.width}px`,
              maxHeight: `${menuPos.maxHeight}px`,
            }}
          >
            {options.length === 0 ? (
              <div className="kite-select-empty">暂无可选项</div>
            ) : (
              options.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isHighlighted = idx === highlightIdx;
                return (
                  <button
                    key={`${opt.value}-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-opt-idx={idx}
                    className={`kite-select-option ${isSelected ? "is-selected" : ""} ${
                      isHighlighted ? "is-highlighted" : ""
                    }`}
                    onMouseEnter={() => setHighlightIdx(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onClick={() => commitOption(opt)}
                  >
                    <span className="kite-select-check" aria-hidden="true">
                      {isSelected ? "✓" : ""}
                    </span>
                    <span className="kite-select-opt-text">{opt.label}</span>
                  </button>
                );
              })
            )}
          </div>,
          document.body
        )}
    </div>
  );
};
