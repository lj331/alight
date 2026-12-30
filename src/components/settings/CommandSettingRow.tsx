import React, { useEffect, useState } from "react";
import type { CommandStatus } from "../../core/settingsStore";
import { ModuleIcon } from "../ModuleIcon";
import { KiteTooltip } from "../KiteTooltip";
import { HotkeyPill } from "./HotkeyPill";
import { formatCompactPath, looksLikeFileOrUrl } from "./settingsUtils";

export const AliasInlineEditor: React.FC<{
  commandId: string;
  alias: string;
  onCommit: (nextAlias: string) => void;
}> = ({ commandId, alias, onCommit }) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(alias);

  useEffect(() => {
    setDraft(alias);
    setEditing(false);
  }, [commandId, alias]);

  const commit = () => {
    setEditing(false);
    const trimmed = draft.trim();
    if (trimmed !== alias.trim()) {
      onCommit(trimmed);
    }
  };

  if (editing) {
    return (
      <div className="alias-wrap">
        <input
          type="text"
          className="alias-input"
          value={draft}
          autoFocus
          placeholder="别名"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              commit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setDraft(alias);
              setEditing(false);
            }
          }}
        />
      </div>
    );
  }

  return (
    <div className="alias-wrap">
      <button
        type="button"
        className={`alias-pill ${alias ? "has-val" : ""}`}
        title="点击编辑触发别名"
        onClick={() => {
          setDraft(alias);
          setEditing(true);
        }}
      >
        {alias || "添加别名"}
      </button>
    </div>
  );
};

interface CommandSettingRowProps {
  commandId: string;
  iconKey?: string;
  iconDataUrl?: string | null;
  iconIsMonochrome?: boolean;
  fallbackText?: string;
  badgeColor?: string;
  title: string;
  subtitle?: string;
  subtitleIsPath?: boolean;
  chips?: Array<{ label: string; kind?: "src" | "confirm" | "conflict" }>;
  enabled: boolean;
  status: CommandStatus;
  /** Omit to hide alias slot on commands that do not support alias triggering */
  showAlias?: boolean;
  alias?: string;
  onCommitAlias?: (nextAlias: string) => void;
  /** Omit hotkeyScope to show "输入即触发" inside the fixed hotkey slot */
  hotkeyScope?: "global" | "window";
  hotkey?: string;
  isRecording: boolean;
  onStartRecord: (targetId: string) => void;
  onCancelRecord: () => void;
  onCommitHotkey?: (accelerator: string) => Promise<boolean>;
  /** Only provided for user-addable/deletable collections */
  onDelete?: () => void;
  onToggleEnabled: () => void;
}

export const CommandSettingRow: React.FC<CommandSettingRowProps> = ({
  commandId,
  iconKey,
  iconDataUrl,
  iconIsMonochrome,
  fallbackText,
  badgeColor,
  title,
  subtitle,
  subtitleIsPath,
  chips = [],
  enabled,
  status,
  showAlias = false,
  alias = "",
  onCommitAlias,
  hotkeyScope,
  hotkey = "",
  isRecording,
  onStartRecord,
  onCancelRecord,
  onCommitHotkey,
  onDelete,
  onToggleEnabled,
}) => {
  const paused = status === "paused-mod" || status === "paused-cmd";

  return (
    <div
      className={`card-row ${paused ? "row-paused" : ""} ${
        status === "conflict" ? "row-conflict" : ""
      }`}
    >
      <div className="row-lead">
        <ModuleIcon
          iconKey={iconKey}
          dataUrl={iconDataUrl}
          iconIsMonochrome={iconIsMonochrome}
          fallbackText={fallbackText}
          badgeColor={badgeColor}
          size="sm"
          tile
          className="module-icon-tile"
        />
        <div className="row-text">
          <div className="row-title">
            <span>{title}</span>
            {chips.map((chip, idx) => (
              <span
                key={`${chip.label}-${idx}`}
                className={
                  chip.kind === "confirm"
                    ? "confirm-chip"
                    : chip.kind === "conflict"
                    ? "status-chip conflict"
                    : "src-chip"
                }
              >
                {chip.label}
              </span>
            ))}
            {status === "conflict" && (
              <span className="status-chip conflict">被外部占用</span>
            )}
          </div>
          {subtitle &&
            ((subtitleIsPath ?? looksLikeFileOrUrl(subtitle)) ? (
              <KiteTooltip text={subtitle}>
                <div className="row-sub-path">{formatCompactPath(subtitle)}</div>
              </KiteTooltip>
            ) : (
              <div className="row-sub">{subtitle}</div>
            ))}
        </div>
      </div>

      {showAlias && onCommitAlias && (
        <AliasInlineEditor
          commandId={commandId}
          alias={alias}
          onCommit={onCommitAlias}
        />
      )}

      {hotkeyScope && onCommitHotkey ? (
        <HotkeyPill
          targetId={commandId}
          value={hotkey}
          status={status}
          isPaused={paused}
          isRecording={isRecording}
          onStartRecord={onStartRecord}
          onCancelRecord={onCancelRecord}
          onCommit={onCommitHotkey}
        />
      ) : (
        <div className="hk-wrap">
          <span className="hk-static-label">输入即触发</span>
        </div>
      )}

      {onDelete && (
        <button
          type="button"
          className="row-del-icon-btn"
          title={`删除「${title}」`}
          aria-label={`删除「${title}」`}
          onClick={onDelete}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            width="13"
            height="13"
            aria-hidden="true"
          >
            <path d="M3 6h18" />
            <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
          </svg>
        </button>
      )}

      <button
        type="button"
        className={`cmd-check ${enabled ? "checked" : ""}`}
        aria-label={enabled ? `停用「${title}」` : `启用「${title}」`}
        title={enabled ? "停用此项" : "启用此项"}
        onClick={onToggleEnabled}
      >
        {enabled ? "✓" : ""}
      </button>
    </div>
  );
};
