import React from "react";
import { CHANGELOG_CATEGORY_META } from "../core/changelog";
import { parseReleaseNotes } from "../core/releaseNotes";

interface ReleaseNotesBodyProps {
  notes?: string | null;
  fallbackVersion?: string;
  pubDate?: string | null;
}

function formatPubDate(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const isoMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  const y = parsed.getFullYear();
  const m = String(parsed.getMonth() + 1).padStart(2, "0");
  const d = String(parsed.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export const ReleaseNotesBody: React.FC<ReleaseNotesBodyProps> = ({
  notes,
  fallbackVersion,
  pubDate,
}) => {
  const parsed = parseReleaseNotes(notes, fallbackVersion);
  const dateLabel = formatPubDate(pubDate);
  const hasStructured =
    parsed.groups.length > 0 || parsed.plainItems.length > 0 || Boolean(parsed.summary);

  if (!hasStructured) {
    return (
      <div className="release-notes-empty">
        暂无详细更新说明
      </div>
    );
  }

  return (
    <div className="release-notes-body">
      {(parsed.title || dateLabel) && (
        <div className="release-notes-meta">
          {parsed.title && <div className="release-notes-title">{parsed.title}</div>}
          {dateLabel && (
            <span className="release-notes-date tabular-nums">发布于 {dateLabel}</span>
          )}
        </div>
      )}

      {parsed.summary && (
        <p className="release-notes-summary">{parsed.summary}</p>
      )}

      {parsed.groups.length > 0 && (
        <div className="changelog-groups release-notes-groups">
          {parsed.groups.map((group, gIdx) => {
            const meta = CHANGELOG_CATEGORY_META[group.category];
            return (
              <div key={`${group.category}-${gIdx}`} className="changelog-group">
                <span className={`changelog-cat-badge is-${meta.tone}`}>
                  {meta.label}
                </span>
                <ul className="changelog-list">
                  {group.items.map((line, iIdx) => (
                    <li key={`${iIdx}-${line}`}>{line}</li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}

      {parsed.plainItems.length > 0 && (
        <ul className="changelog-list release-notes-plain-list">
          {parsed.plainItems.map((line, iIdx) => (
            <li key={`${iIdx}-${line}`}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  );
};
