import React, { useEffect, useRef } from "react";
import type { HeroDrawerSpec } from "../core/types";
import { usePointerMoveIntent } from "../core/usePointerMoveIntent";
import { OverlayScrollbar } from "./OverlayScrollbar";

interface OutputDrawerProps {
  drawer: HeroDrawerSpec;
  activeIndex?: number;
  autoExpand?: boolean;
  onToggleAutoExpand?: () => void;
  onClear?: () => void;
  onHoverIndex?: (index: number) => void;
  onSelectIndex?: (index: number) => void;
}

export function formatExprDisplay(expr: string): string {
  return expr
    .replace(/\s*\*\s*/g, " × ")
    .replace(/\s*\/\s*/g, " ÷ ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export const OutputDrawer: React.FC<OutputDrawerProps> = ({
  drawer,
  activeIndex = -1,
  autoExpand = false,
  onToggleAutoExpand,
  onClear,
  onHoverIndex,
  onSelectIndex,
}) => {
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const checkPointerMoved = usePointerMoveIntent(`${drawer.items.length}|${activeIndex}`);

  useEffect(() => {
    if (activeIndex < 0) return;
    rowRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, drawer.items.length]);

  const showAutoExpand = Boolean(drawer.supportsAutoExpand && onToggleAutoExpand);
  const showClear = Boolean(drawer.canClear && drawer.items.length > 0 && onClear);
  const showHeaderAction = Boolean(drawer.headerActionLabel && drawer.onHeaderAction);

  return (
    <div className="output-drawer" role="region" aria-label={drawer.title}>
      <div className="drawer-head">
        <span className="drawer-head-title">{drawer.title}</span>
        <div className="drawer-head-right">
          {showHeaderAction && (
            <button
              type="button"
              className="drawer-link"
              onClick={(e) => {
                e.stopPropagation();
                void drawer.onHeaderAction?.();
              }}
            >
              {drawer.headerActionLabel}
            </button>
          )}
          {showAutoExpand && (
            <button
              type="button"
              className={`drawer-link ${autoExpand ? "is-on" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggleAutoExpand?.();
              }}
            >
              {autoExpand ? "✓ 自动展开" : "自动展开"}
            </button>
          )}
          {showClear && (
            <button
              type="button"
              className="drawer-link"
              onClick={(e) => {
                e.stopPropagation();
                onClear?.();
              }}
            >
              清空
            </button>
          )}
        </div>
      </div>

      {drawer.items.length === 0 ? (
        <div className="drawer-empty">
          {drawer.emptyText || "暂无更多内容"}
        </div>
      ) : (
        <OverlayScrollbar className="drawer-scroll-shell" maxHeight={170}>
          {drawer.items.map((item, idx) => {
            const isActive = idx === activeIndex;
            return (
              <div
                key={item.id}
                ref={(el) => {
                  rowRefs.current[idx] = el;
                }}
                className={`history-row ${isActive ? "is-active" : ""}`}
                role="option"
                aria-selected={isActive}
                onMouseMove={(e) => {
                  if (!checkPointerMoved(e)) return;
                  if (idx !== activeIndex) {
                    onHoverIndex?.(idx);
                  }
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (onSelectIndex) {
                    onSelectIndex(idx);
                  } else {
                    void item.onSelect();
                  }
                }}
              >
                <span className="history-left">
                  {item.swatchColor && (
                    <span
                      className="drawer-swatch"
                      style={{ backgroundColor: item.swatchColor }}
                      aria-hidden="true"
                    />
                  )}
                  <span className="history-expr">{item.label}</span>
                </span>
                <span className="history-right">
                  <span className="history-res tabular-nums">{item.value}</span>
                  {item.meta && (
                    <span className="history-meta tabular-nums">{item.meta}</span>
                  )}
                </span>
              </div>
            );
          })}
        </OverlayScrollbar>
      )}
    </div>
  );
};
