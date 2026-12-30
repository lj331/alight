import React from "react";
import type { HeroOutputView } from "../core/types";
import { formatAcceleratorDisplay } from "../core/keyboard";
import { ModuleIcon } from "./ModuleIcon";
import { OutputDrawer, formatExprDisplay } from "./OutputDrawer";

interface HeroCardProps {
  hero: HeroOutputView;
  copyHotkey: string;
  backfillHotkey: string;
  expanded: boolean;
  drawerActiveIndex: number;
  autoExpand: boolean;
  onToggleExpand: () => void;
  onToggleAutoExpand: () => void;
  onClearHistory: () => void;
  onHoverDrawerIndex: (index: number) => void;
  onSelectDrawerIndex: (index: number) => void;
  onExecuteHero?: () => void;
  onRefocusInput?: () => void;
}

function compactHotkeyLabel(accel: string): string {
  return formatAcceleratorDisplay(accel).replace(/\s*\+\s*/g, "+");
}

export const HeroCard: React.FC<HeroCardProps> = ({
  hero,
  copyHotkey,
  backfillHotkey,
  expanded,
  drawerActiveIndex,
  autoExpand,
  onToggleExpand,
  onToggleAutoExpand,
  onClearHistory,
  onHoverDrawerIndex,
  onSelectDrawerIndex,
  onExecuteHero,
  onRefocusInput,
}) => {
  const isError = hero.status === "error";
  const isCalc = hero.kind === "calculator";
  const drawer = hero.drawer;
  const hasDrawer = Boolean(drawer);
  const canExecutePrimary =
    hero.status === "ok" && typeof hero.onPrimaryAction === "function";
  const microLabel = hero.shortBadge || hero.badgeText;

  const handleCardClick = () => {
    if (canExecutePrimary) {
      if (onExecuteHero) {
        onExecuteHero();
      } else {
        void hero.onPrimaryAction?.();
      }
      return;
    }
    if (hasDrawer) {
      onToggleExpand();
      onRefocusInput?.();
    }
  };

  const handleToggleChevron = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onToggleExpand();
    onRefocusInput?.();
  };

  const drawerToggleTitle = isCalc
    ? expanded
      ? "收起历史计算记录 (Esc)"
      : "展开历史计算记录 (↓)"
    : expanded
    ? "收起更多换算 (Esc)"
    : "展开更多换算 (↓)";

  return (
    <div
      className={`output-module ${isError ? "is-error" : ""} ${
        hasDrawer && expanded ? "is-expanded" : ""
      }`}
      onMouseDown={(e) => {
        e.preventDefault();
      }}
    >
      <div
        className="calc-card"
        onClick={handleCardClick}
        title={
          canExecutePrimary
            ? "点击复制结果"
            : hasDrawer
            ? drawerToggleTitle
            : undefined
        }
      >
        <div className="calc-left">
          <div className="hero-icon-col">
            {isCalc ? (
              <span className="calc-eq">{hero.status === "ok" ? "=" : "≈"}</span>
            ) : (
              <ModuleIcon
                iconKey={hero.moduleId}
                size="sm"
                tile
                className="module-icon-tile"
              />
            )}
            <span className="icon-micro-label">{microLabel}</span>
          </div>

          <div className="hero-main-line">
            {isCalc ? (
              hero.status === "ok" ? (
                <>
                  <span className="calc-result tabular-nums">
                    {hero.primaryText}
                  </span>
                  <span className="calc-expr tabular-nums">
                    {formatExprDisplay(hero.expression)}
                  </span>
                </>
              ) : (
                <span className="calc-status-msg">{hero.primaryText}</span>
              )
            ) : (
              <>
                <span className="calc-result tabular-nums">
                  {hero.primaryText}
                </span>
                {(hero.secondaryText || hero.expression) && (
                  <span className="calc-expr tabular-nums">
                    {hero.secondaryText || hero.expression}
                  </span>
                )}
              </>
            )}
          </div>
        </div>

        <div className="calc-actions">
          {hero.status === "ok" && (
            <div className="shortcut-hint-stack" aria-hidden="true">
              {(!isCalc || copyHotkey) && (
                <div className="shortcut-hint-line" data-mod="primary">
                  <span className="shortcut-hint-key">
                    {isCalc ? compactHotkeyLabel(copyHotkey) : "Enter"}
                  </span>{" "}
                  复制
                </div>
              )}
              {isCalc && hero.onSecondaryAction ? (
                backfillHotkey ? (
                  <div
                    className="shortcut-hint-line"
                    data-mod={
                      /ctrl/i.test(backfillHotkey)
                        ? "ctrl"
                        : /shift/i.test(backfillHotkey)
                        ? "shift"
                        : undefined
                    }
                  >
                    <span className="shortcut-hint-key">
                      {compactHotkeyLabel(backfillHotkey)}
                    </span>{" "}
                    回填
                  </div>
                ) : null
              ) : hasDrawer ? (
                <div className="shortcut-hint-line">
                  <span className="shortcut-hint-key">↓</span>{" "}
                  {expanded ? "选择更多" : "更多换算"}
                </div>
              ) : hero.expression ? (
                <div className="shortcut-hint-line tabular-nums">
                  {hero.expression}
                </div>
              ) : null}
            </div>
          )}

          {hasDrawer && (
            <button
              type="button"
              className="drawer-chevron-btn"
              aria-label={drawerToggleTitle}
              aria-expanded={expanded}
              title={drawerToggleTitle}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onClick={handleToggleChevron}
            >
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

      {hasDrawer && expanded && drawer && (
        <div
          onMouseDown={(e) => {
            e.preventDefault();
          }}
        >
          <OutputDrawer
            drawer={drawer}
            activeIndex={drawerActiveIndex}
            autoExpand={autoExpand}
            onToggleAutoExpand={
              drawer.supportsAutoExpand
                ? () => {
                    onToggleAutoExpand();
                    onRefocusInput?.();
                  }
                : undefined
            }
            onClear={
              drawer.canClear
                ? () => {
                    onClearHistory();
                    onRefocusInput?.();
                  }
                : undefined
            }
            onHoverIndex={onHoverDrawerIndex}
            onSelectIndex={(idx) => {
              onSelectDrawerIndex(idx);
              onRefocusInput?.();
            }}
          />
        </div>
      )}
    </div>
  );
};
