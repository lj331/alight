import React, { useEffect, useRef } from "react";
import type { HighlightRange } from "../types/command";
import type { ResultRowModel } from "../core/types";
import { formatAcceleratorDisplay } from "../core/keyboard";
import { ModuleIcon } from "./ModuleIcon";

interface ResultListProps {
  items: ResultRowModel[];
  activeIndex: number;
  shouldScrollActive: boolean;
  hasAppsLoaded: boolean;
  query: string;
  isAsyncLoading?: boolean;
  hideEmptyState?: boolean;
  onHoverIndex: (index: number) => void;
  onExecuteItem?: (item: ResultRowModel) => void;
}

function renderHighlightedTitle(title: string, ranges?: HighlightRange[]) {
  if (!ranges || ranges.length === 0) return title;
  const parts: React.ReactNode[] = [];
  let cursor = 0;

  for (let i = 0; i < ranges.length; i++) {
    const start = Math.max(0, Math.min(title.length, ranges[i].start));
    const end = Math.max(start, Math.min(title.length, ranges[i].end));
    if (start > cursor) {
      parts.push(title.slice(cursor, start));
    }
    if (end > start) {
      parts.push(<mark key={`${start}-${end}`}>{title.slice(start, end)}</mark>);
    }
    cursor = Math.max(cursor, end);
  }
  if (cursor < title.length) {
    parts.push(title.slice(cursor));
  }
  return parts;
}

export const ResultList: React.FC<ResultListProps> = ({
  items,
  activeIndex,
  shouldScrollActive,
  hasAppsLoaded,
  query,
  isAsyncLoading = false,
  hideEmptyState = false,
  onHoverIndex,
  onExecuteItem,
}) => {
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);

  useEffect(() => {
    // Only auto-scroll on keyboard navigation — never clip rows during mouse hover
    if (!shouldScrollActive || activeIndex < 0) return;
    const activeEl = rowRefs.current[activeIndex];
    if (activeEl) {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, items.length, shouldScrollActive]);

  if (items.length === 0) {
    if (hideEmptyState || isAsyncLoading) return null;
    return (
      <div className="empty-state">
        {!hasAppsLoaded && !query
          ? "正在扫描已安装的应用…"
          : "未找到匹配的应用或命令"}
      </div>
    );
  }

  return (
    <div className="result-list" role="listbox">
      {items.map((item, idx) => {
        const isActive = idx === activeIndex;
        const fallbackBadge =
          item.badgeText ?? (Array.from(item.title)[0]?.toUpperCase() || "应");
        const tagLabel = item.tagText || "命令";
        const isTabComplete = item.primaryActionLabel === "补全前缀";
        const primaryHintKey = isTabComplete ? "Tab" : "Enter";
        const primaryHintVerb = isTabComplete
          ? "补全"
          : item.primaryActionLabel || "执行";
        const secondaryHintKey = item.secondaryActionLabel
          ? "Ctrl+Enter"
          : item.shiftActionLabel
          ? "Shift+Enter"
          : "";
        const secondaryHintVerb =
          item.secondaryActionLabel || item.shiftActionLabel || "";

        return (
          <div
            key={item.id}
            ref={(el) => {
              rowRefs.current[idx] = el;
            }}
            className={`result-row ${isActive ? "is-active" : ""}`}
            role="option"
            aria-selected={isActive}
            onMouseDown={(e) => {
              e.preventDefault();
            }}
            onMouseEnter={() => onHoverIndex(idx)}
            onClick={() => {
              if (onExecuteItem) {
                onExecuteItem(item);
              } else {
                void item.onPrimaryAction();
              }
            }}
          >
            <div className="row-icon-col">
              <ModuleIcon
                iconKey={item.icon}
                dataUrl={item.iconDataUrl}
                fallbackText={fallbackBadge}
                badgeColor={item.badgeColor}
                size="md"
                tile
                className="module-icon-tile"
              />
              <span className="icon-micro-label">{tagLabel}</span>
            </div>

            <div className="item-meta">
              <div className="item-title">
                {renderHighlightedTitle(item.title, item.highlights)}
              </div>
              {item.subtitle && (
                <div className="item-subline">
                  <span className="item-subtext">{item.subtitle}</span>
                </div>
              )}
            </div>

            <div className="row-right-actions">
              {isActive ? (
                secondaryHintKey ? (
                  <div className="shortcut-hint-stack" aria-hidden="true">
                    <div className="shortcut-hint-line">
                      <span className="shortcut-hint-key">{primaryHintKey}</span>{" "}
                      {primaryHintVerb}
                    </div>
                    <div className="shortcut-hint-line">
                      <span className="shortcut-hint-key">
                        {secondaryHintKey}
                      </span>{" "}
                      {secondaryHintVerb}
                    </div>
                  </div>
                ) : item.hotkey ? (
                  <span className="keycap">
                    {formatAcceleratorDisplay(item.hotkey)}
                  </span>
                ) : (
                  <span className="row-enter-hint">{primaryHintKey}</span>
                )
              ) : (
                item.hotkey && (
                  <span className="keycap">
                    {formatAcceleratorDisplay(item.hotkey)}
                  </span>
                )
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
