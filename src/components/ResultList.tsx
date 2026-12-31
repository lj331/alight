import React, { useEffect, useLayoutEffect, useRef } from "react";
import type { HighlightRange } from "../types/command";
import type { ResultRowModel } from "../core/types";
import { formatAcceleratorDisplay } from "../core/keyboard";
import { usePointerMoveIntent } from "../core/usePointerMoveIntent";
import { ModuleIcon } from "./ModuleIcon";

export interface FlattenedRowEntry {
  item: ResultRowModel;
  parentId?: string;
  isChild: boolean;
}

export function flattenVisibleRows(
  items: ResultRowModel[],
  expandedGroupIds: Set<string>
): FlattenedRowEntry[] {
  const flat: FlattenedRowEntry[] = [];
  for (const item of items) {
    flat.push({ item, isChild: false });
    if (item.children && item.children.length > 0 && expandedGroupIds.has(item.id)) {
      for (const child of item.children) {
        flat.push({ item: child, parentId: item.id, isChild: true });
      }
    }
  }
  return flat;
}

function getOffsetTopInList(el: HTMLElement, listEl: HTMLElement): number {
  let y = 0;
  let cur: HTMLElement | null = el;
  while (cur && cur !== listEl) {
    y += cur.offsetTop;
    const parent = cur.offsetParent as HTMLElement | null;
    if (!parent) break;
    cur = parent;
  }
  return y;
}

interface ResultListProps {
  items: ResultRowModel[];
  activeIndex: number;
  shouldScrollActive: boolean;
  isKeyboardNav?: boolean;
  hasQuickGridAbove?: boolean;
  shownTick?: number;
  hasAppsLoaded: boolean;
  query: string;
  isAsyncLoading?: boolean;
  hideEmptyState?: boolean;
  expandedGroupIds?: Set<string>;
  keyboardFx?: boolean;
  confirmPulseTick?: number;
  boundaryBump?: "up" | "down" | null;
  onFocusYChange?: (yPx: number | null, accent?: string) => void;
  onToggleGroup?: (groupId: string) => void;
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
  isKeyboardNav = true,
  hasQuickGridAbove = false,
  shownTick = 0,
  hasAppsLoaded,
  query,
  isAsyncLoading = false,
  hideEmptyState = false,
  expandedGroupIds,
  keyboardFx = true,
  confirmPulseTick = 0,
  boundaryBump = null,
  onFocusYChange,
  onToggleGroup,
  onHoverIndex,
  onExecuteItem,
}) => {
  const listRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const scrollRafRef = useRef<number | null>(null);
  const expanded = expandedGroupIds ?? new Set<string>();
  const pointerResetKey = `${shownTick}|${query}|${items.length}|${isKeyboardNav ? activeIndex : "m"}`;
  const checkPointerMoved = usePointerMoveIntent(pointerResetKey);

  const syncFocusAura = (rowEl: HTMLElement | null) => {
    if (!onFocusYChange) return;
    if (!rowEl || !listRef.current) {
      onFocusYChange(null);
      return;
    }
    const launcherEl = listRef.current.closest(".launcher");
    if (!launcherEl) return;
    const lRect = launcherEl.getBoundingClientRect();
    const rRect = rowEl.getBoundingClientRect();
    const centerY = rRect.top - lRect.top + rRect.height * 0.5;
    if (Number.isFinite(centerY)) {
      onFocusYChange(centerY, rowEl.dataset.accent || undefined);
    }
  };

  useLayoutEffect(() => {
    const listEl = listRef.current;
    const pillEl = pillRef.current;
    let flatCount = 0;
    for (const item of items) {
      flatCount += 1;
      if (item.children && item.children.length > 0 && expanded.has(item.id)) {
        flatCount += item.children.length;
      }
    }
    rowRefs.current.length = flatCount;

    if (!listEl || !pillEl || !keyboardFx || activeIndex < 0) {
      if (pillEl) {
        pillEl.classList.remove(
          "is-ready",
          "is-in-group-parent",
          "is-in-group-child",
          "is-in-group-last"
        );
      }
      if (!hasQuickGridAbove) {
        onFocusYChange?.(null);
      }
      return;
    }
    const rowEl = rowRefs.current[activeIndex];
    if (!rowEl) {
      pillEl.classList.remove("is-ready");
      if (!hasQuickGridAbove) {
        onFocusYChange?.(null);
      }
      return;
    }
    // Scroll active row into view before measuring bounding rect for outer aura
    if (shouldScrollActive) {
      const viewport = listEl.closest(".scroll-viewport") as HTMLElement | null;
      if (viewport && activeIndex === 0 && !hasQuickGridAbove) {
        // Preserve .launcher-body top padding (12px) when wrapping back to the first item
        viewport.scrollTop = 0;
      } else {
        rowEl.scrollIntoView({ block: "nearest" });
      }
    }
    const y = getOffsetTopInList(rowEl, listEl);
    const h = rowEl.offsetHeight || 54;
    pillEl.style.setProperty("--pill-y", `${y}px`);
    pillEl.style.height = `${h}px`;

    const isChild = rowEl.classList.contains("is-child");
    const groupEl = rowEl.closest(".result-group.is-expanded");
    const isGroupParent = Boolean(groupEl && !isChild);
    const isGroupLast = Boolean(
      groupEl && isChild && !rowEl.nextElementSibling
    );

    pillEl.classList.toggle("is-in-group-parent", isGroupParent);
    pillEl.classList.toggle("is-in-group-child", isChild);
    pillEl.classList.toggle("is-in-group-last", isGroupLast);
    pillEl.classList.add("is-ready");

    syncFocusAura(rowEl);
  }, [activeIndex, items, expandedGroupIds, keyboardFx, shouldScrollActive, hasQuickGridAbove, onFocusYChange]);

  useEffect(() => {
    if (!keyboardFx || !onFocusYChange) return;
    const viewport = listRef.current?.closest(".scroll-viewport");
    if (!viewport) return;
    const onScroll = () => {
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = null;
        if (activeIndex < 0) {
          if (!hasQuickGridAbove) {
            onFocusYChange(null);
          }
          return;
        }
        syncFocusAura(rowRefs.current[activeIndex] ?? null);
      });
    };
    viewport.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      viewport.removeEventListener("scroll", onScroll);
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [activeIndex, hasQuickGridAbove, keyboardFx, onFocusYChange]);

  useEffect(() => {
    if (!keyboardFx || (items.length === 0 && !hasQuickGridAbove)) {
      onFocusYChange?.(null);
    }
  }, [items.length, hasQuickGridAbove, keyboardFx, onFocusYChange]);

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

  let flatCursor = 0;

  const renderRow = (
    item: ResultRowModel,
    flatIdx: number,
    isChild: boolean,
    hasChildren: boolean,
    isExpanded: boolean
  ) => {
    const isActive = flatIdx === activeIndex;
    const fallbackBadge =
      item.badgeText ?? (Array.from(item.title)[0]?.toUpperCase() || "应");
    const tagLabel = item.tagText || "命令";
    const isTabComplete = item.primaryActionLabel === "补全前缀";
    const primaryHintKey = isTabComplete ? "Tab" : "Enter";
    const primaryHintVerb = isTabComplete
      ? "补全"
      : item.primaryActionLabel || "执行";
    const showShiftFirst = Boolean(item.preferShiftHint && item.shiftActionLabel);
    const secondaryModKey: "ctrl" | "shift" | "" = showShiftFirst
      ? "shift"
      : item.secondaryActionLabel
      ? "ctrl"
      : item.shiftActionLabel
      ? "shift"
      : "";
    const secondaryHintKey = showShiftFirst
      ? "Shift+Enter"
      : item.secondaryActionLabel
      ? "Ctrl+Enter"
      : item.shiftActionLabel
      ? "Shift+Enter"
      : "";
    const secondaryHintVerb = showShiftFirst
      ? item.shiftActionLabel || ""
      : item.secondaryActionLabel || item.shiftActionLabel || "";

    return (
      <div
        key={item.id}
        ref={(el) => {
          rowRefs.current[flatIdx] = el;
        }}
        data-accent={item.badgeColor || undefined}
        className={`result-row ${isActive ? "is-active" : ""} ${
          isChild ? "is-child" : ""
        }`}
        role="option"
        aria-selected={isActive}
        aria-expanded={hasChildren ? isExpanded : undefined}
        onMouseDown={(e) => {
          e.preventDefault();
        }}
        onMouseMove={(e) => {
          if (!checkPointerMoved(e)) return;
          if (flatIdx !== activeIndex) {
            onHoverIndex(flatIdx);
          }
        }}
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
            iconIsMonochrome={item.iconIsMonochrome}
            fallbackText={fallbackBadge}
            badgeColor={item.badgeColor}
            size={isChild ? "sm" : "md"}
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
                <div className="shortcut-hint-line" data-mod="primary">
                  <span className="shortcut-hint-key">{primaryHintKey}</span>{" "}
                  {primaryHintVerb}
                </div>
                <div className="shortcut-hint-line" data-mod={secondaryModKey}>
                  <span className="shortcut-hint-key">{secondaryHintKey}</span>{" "}
                  {secondaryHintVerb}
                </div>
              </div>
            ) : item.hotkey ? (
              <span className="keycap">
                {formatAcceleratorDisplay(item.hotkey)}
              </span>
            ) : (
              <span className="row-enter-hint" data-mod="primary">
                {primaryHintKey}
              </span>
            )
          ) : (
            item.hotkey && (
              <span className="keycap">
                {formatAcceleratorDisplay(item.hotkey)}
              </span>
            )
          )}
          {hasChildren && onToggleGroup && (
            <button
              type="button"
              className={`row-group-toggle ${isExpanded ? "is-expanded" : ""}`}
              title={isExpanded ? "收起更多操作 (← / Tab)" : "展开更多操作 (→ / Tab)"}
              aria-label={isExpanded ? "收起更多操作" : "展开更多操作"}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onClick={(e) => {
                e.stopPropagation();
                onToggleGroup(item.id);
              }}
            >
              <span className="row-group-count">+{item.children!.length}</span>
              <svg
                className="drawer-chevron"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>
          )}
        </div>
      </div>
    );
  };

  const confirmClass =
    keyboardFx && confirmPulseTick > 0
      ? confirmPulseTick % 2 === 1
        ? "is-confirming-a"
        : "is-confirming-b"
      : "";
  const pillClasses = [
    "result-focus-pill",
    confirmClass,
    boundaryBump === "up" ? "is-bump-up" : "",
    boundaryBump === "down" ? "is-bump-down" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={listRef}
      className={`result-list ${keyboardFx ? "has-kbd-fx" : ""} ${
        isKeyboardNav ? "is-kbd-nav" : ""
      }`}
      role="listbox"
    >
      <div ref={pillRef} className={pillClasses} aria-hidden="true" />
      {items.map((item) => {
        const hasChildren = Boolean(item.children && item.children.length > 0);
        const isExpanded = hasChildren && expanded.has(item.id);
        const parentIdx = flatCursor++;

        if (!hasChildren) {
          return renderRow(item, parentIdx, false, false, false);
        }

        return (
          <div
            key={`group:${item.id}`}
            className={`result-group ${isExpanded ? "is-expanded" : ""}`}
          >
            {renderRow(item, parentIdx, false, true, isExpanded)}
            {isExpanded && (
              <div className="row-group-drawer">
                {item.children!.map((child) => {
                  const childIdx = flatCursor++;
                  return renderRow(child, childIdx, true, false, false);
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
