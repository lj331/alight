import React, { useLayoutEffect, useRef } from "react";
import type { QuickDashboardCardModel } from "../core/quickDashboard";
import { usePointerMoveIntent } from "../core/usePointerMoveIntent";
import { ModuleIcon } from "./ModuleIcon";

interface QuickDashboardGridProps {
  cards: QuickDashboardCardModel[];
  activeCardIndex: number;
  shouldScrollActive: boolean;
  isKeyboardNav: boolean;
  shownTick: number;
  keyboardFx?: boolean;
  confirmPulseTick?: number;
  onFocusYChange?: (yPx: number | null, accent?: string) => void;
  onHoverCard: (index: number) => void;
  onExecuteCard: (card: QuickDashboardCardModel) => void;
}

export const QuickDashboardGrid: React.FC<QuickDashboardGridProps> = ({
  cards,
  activeCardIndex,
  shouldScrollActive,
  isKeyboardNav,
  shownTick,
  keyboardFx = true,
  confirmPulseTick = 0,
  onFocusYChange,
  onHoverCard,
  onExecuteCard,
}) => {
  const gridRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Array<HTMLDivElement | null>>([]);
  const resetKey = `${shownTick}|${cards.length}|${isKeyboardNav ? activeCardIndex : "m"}`;
  const checkPointerMoved = usePointerMoveIntent(resetKey);

  useLayoutEffect(() => {
    cardRefs.current.length = cards.length;
    if (activeCardIndex < 0 || activeCardIndex >= cards.length) {
      return;
    }
    const el = cardRefs.current[activeCardIndex];
    if (!el) return;
    if (shouldScrollActive) {
      const viewport = gridRef.current?.closest(".scroll-viewport") as HTMLElement | null;
      if (viewport && activeCardIndex < 4) {
        viewport.scrollTop = 0;
      } else {
        el.scrollIntoView({ block: "nearest" });
      }
    }
    if (keyboardFx && onFocusYChange) {
      const launcherEl = gridRef.current?.closest(".launcher");
      if (launcherEl) {
        const lRect = launcherEl.getBoundingClientRect();
        const cRect = el.getBoundingClientRect();
        const centerY = cRect.top - lRect.top + cRect.height * 0.5;
        if (Number.isFinite(centerY)) {
          onFocusYChange(centerY, el.dataset.accent || undefined);
        }
      }
    }
  }, [activeCardIndex, cards.length, keyboardFx, onFocusYChange, shouldScrollActive]);

  if (cards.length === 0) return null;

  const count = cards.length;
  const cols = Math.max(1, Math.min(4, count));
  const layoutClass =
    count === 1 ? "qd-grid--single" : count === 2 ? "qd-grid--pair" : "qd-grid--multi";
  const confirmClass =
    keyboardFx && confirmPulseTick > 0
      ? confirmPulseTick % 2 === 1
        ? "is-confirming-a"
        : "is-confirming-b"
      : "";

  const toneClass = (tone: QuickDashboardCardModel["statusTone"]) =>
    tone === "active" ? "tone-on" : tone === "warn" ? "tone-warn" : "tone-idle";

  return (
    <div
      ref={gridRef}
      className={`qd-grid ${layoutClass} ${isKeyboardNav ? "is-kbd-nav" : ""}`}
      style={{ "--qd-cols": cols } as React.CSSProperties}
      role="listbox"
      aria-orientation="horizontal"
      aria-label="快捷控制面板"
    >
      {cards.map((card, idx) => {
        const isActive = idx === activeCardIndex;
        const tone = toneClass(card.statusTone);
        const cardClasses = [
          "qd-card",
          tone,
          isActive ? "is-active" : "",
          isActive ? confirmClass : "",
        ]
          .filter(Boolean)
          .join(" ");

        if (count === 1) {
          return (
            <div
              key={card.id}
              ref={(el) => {
                cardRefs.current[idx] = el;
              }}
              data-accent={card.badgeColor}
              className={`${cardClasses} qd-card--single`}
              role="option"
              aria-selected={isActive}
              onMouseDown={(e) => {
                e.preventDefault();
              }}
              onMouseMove={(e) => {
                if (!checkPointerMoved(e)) return;
                if (idx !== activeCardIndex) {
                  onHoverCard(idx);
                }
              }}
              onClick={() => onExecuteCard(card)}
            >
              <div className="row-icon-col">
                <ModuleIcon
                  iconKey={card.icon}
                  dataUrl={card.iconDataUrl}
                  fallbackText={Array.from(card.title)[0] || "快"}
                  badgeColor={card.badgeColor}
                  size="md"
                  tile
                  className="module-icon-tile"
                />
                <span className={`icon-micro-label qd-micro-status ${tone}`}>
                  {card.statusLabel}
                </span>
              </div>

              <div className="item-meta">
                <div className="item-title qd-single-title-row">
                  <span>{card.title}</span>
                  <span className={`qd-state-dot ${tone}`} aria-hidden="true" />
                  <span className={`qd-state-inline ${tone}`}>{card.statusLabel}</span>
                </div>
                <div className="item-subline">
                  <span className="item-subtext">{card.detailSubtitle}</span>
                </div>
              </div>

              <div className="row-right-actions">
                <div className="shortcut-hint-stack" aria-hidden="true">
                  <div className="shortcut-hint-line" data-mod="primary">
                    <span className="shortcut-hint-key">Enter</span>{" "}
                    {card.primaryActionLabel}
                  </div>
                  {card.secondaryActionLabel && (
                    <div className="shortcut-hint-line" data-mod="ctrl">
                      <span className="shortcut-hint-key">Ctrl+Enter</span>{" "}
                      {card.secondaryActionLabel}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        }

        if (count === 2) {
          return (
            <div
              key={card.id}
              ref={(el) => {
                cardRefs.current[idx] = el;
              }}
              data-accent={card.badgeColor}
              className={`${cardClasses} qd-card--pair`}
              role="option"
              aria-selected={isActive}
              onMouseDown={(e) => {
                e.preventDefault();
              }}
              onMouseMove={(e) => {
                if (!checkPointerMoved(e)) return;
                if (idx !== activeCardIndex) {
                  onHoverCard(idx);
                }
              }}
              onClick={() => onExecuteCard(card)}
            >
              <div className="qd-pair-left">
                <ModuleIcon
                  iconKey={card.icon}
                  dataUrl={card.iconDataUrl}
                  fallbackText={Array.from(card.title)[0] || "快"}
                  badgeColor={card.badgeColor}
                  size="sm"
                  tile
                  className="module-icon-tile qd-pair-icon"
                />
                <div className="qd-pair-meta">
                  <div className="qd-pair-title-row">
                    <span className="qd-card-title">{card.title}</span>
                    <span className={`qd-status-pill ${tone}`}>
                      <span className={`qd-state-dot ${tone}`} aria-hidden="true" />
                      <span>{card.statusLabel}</span>
                    </span>
                  </div>
                  <div className="qd-card-sub">{card.detailSubtitle}</div>
                </div>
              </div>
              {isActive && (
                <div className="shortcut-hint-stack qd-pair-hints" aria-hidden="true">
                  <div className="shortcut-hint-line" data-mod="primary">
                    <span className="shortcut-hint-key">Enter</span>{" "}
                    {card.primaryActionLabel}
                  </div>
                  {card.secondaryActionLabel && (
                    <div className="shortcut-hint-line" data-mod="ctrl">
                      <span className="shortcut-hint-key">Ctrl+Enter</span>{" "}
                      {card.secondaryActionLabel}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        }

        return (
          <div
            key={card.id}
            ref={(el) => {
              cardRefs.current[idx] = el;
            }}
            data-accent={card.badgeColor}
            className={cardClasses}
            role="option"
            aria-selected={isActive}
            onMouseDown={(e) => {
              e.preventDefault();
            }}
            onMouseMove={(e) => {
              if (!checkPointerMoved(e)) return;
              if (idx !== activeCardIndex) {
                onHoverCard(idx);
              }
            }}
            onClick={() => onExecuteCard(card)}
          >
            <div className="qd-card-top">
              <div className="qd-card-head">
                <ModuleIcon
                  iconKey={card.icon}
                  dataUrl={card.iconDataUrl}
                  fallbackText={Array.from(card.title)[0] || "快"}
                  badgeColor={card.badgeColor}
                  size="sm"
                  className="qd-card-icon"
                />
                <span className="qd-card-title">{card.title}</span>
              </div>
              <span className={`qd-card-status ${tone}`}>
                <span className={`qd-state-dot ${tone}`} aria-hidden="true" />
                <span>{card.statusLabel}</span>
              </span>
            </div>
            <div className="qd-card-sub">{card.subtitle}</div>
          </div>
        );
      })}
    </div>
  );
};
