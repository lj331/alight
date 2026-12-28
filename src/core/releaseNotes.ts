import {
  CHANGELOG_ENTRIES,
  type ChangelogCategory,
  type ChangelogGroup,
} from "./changelog";

export interface ParsedReleaseNotes {
  title?: string;
  summary?: string;
  groups: ChangelogGroup[];
  plainItems: string[];
}

const CATEGORY_HEADING_MAP: Record<string, ChangelogCategory> = {
  新增功能: "feat",
  功能优化: "improve",
  问题修复: "fix",
};

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

function normalizeVersionKey(raw?: string | null): string {
  return (raw ?? "").trim().replace(/^v/i, "").toLowerCase();
}

function lookupFallbackChangelog(version?: string | null): ParsedReleaseNotes | null {
  const key = normalizeVersionKey(version);
  if (!key) return null;
  const entry = CHANGELOG_ENTRIES.find(
    (item) => normalizeVersionKey(item.version) === key
  );
  if (!entry) return null;
  return {
    title: entry.title,
    groups: entry.groups.map((g) => ({
      category: g.category,
      items: [...g.items],
    })),
    plainItems: [],
  };
}

export function parseReleaseNotes(
  rawNotes?: string | null,
  fallbackVersion?: string
): ParsedReleaseNotes {
  const normalized = (rawNotes ?? "").replace(/\r\n/g, "\n").trim();

  if (normalized) {
    // Strip GitHub-only installation & SHA256 verification footer section
    const footerMatch = normalized.match(/^###\s*安装与安全校验说明\b/m);
    const trimmedBody = footerMatch && footerMatch.index !== undefined
      ? normalized.slice(0, footerMatch.index).trim()
      : normalized;

    const lines = trimmedBody.split("\n");
    let startIdx = 0;
    let title: string | undefined;

    while (startIdx < lines.length && lines[startIdx].trim() === "") {
      startIdx += 1;
    }

    if (startIdx < lines.length && /^##\s+/.test(lines[startIdx].trim())) {
      const heading = lines[startIdx].trim();
      const titleMatch = heading.match(/(?:[—–]|\s-\s)\s*(.+)$/);
      if (titleMatch && titleMatch[1].trim()) {
        title = stripInlineMarkdown(titleMatch[1]);
      }
      startIdx += 1;
    }

    const groups: ChangelogGroup[] = [];
    const plainItems: string[] = [];
    const plainLines: string[] = [];
    let currentGroup: ChangelogGroup | null = null;

    for (let i = startIdx; i < lines.length; i += 1) {
      const rawLine = lines[i].trim();
      if (!rawLine) continue;

      const catHeadingMatch = rawLine.match(/^###\s+(.+)$/);
      if (catHeadingMatch) {
        const headingLabel = stripInlineMarkdown(catHeadingMatch[1]);
        const mapped = CATEGORY_HEADING_MAP[headingLabel];
        if (mapped) {
          currentGroup = { category: mapped, items: [] };
          groups.push(currentGroup);
        } else {
          currentGroup = null;
          plainLines.push(headingLabel);
        }
        continue;
      }

      const bulletMatch = rawLine.match(/^(?:[-*•])\s+(.+)$/);
      if (bulletMatch) {
        const itemText = stripInlineMarkdown(bulletMatch[1]);
        if (!itemText) continue;
        if (currentGroup) {
          currentGroup.items.push(itemText);
        } else {
          plainItems.push(itemText);
        }
        continue;
      }

      const textLine = stripInlineMarkdown(rawLine);
      if (!textLine) continue;
      if (currentGroup) {
        currentGroup.items.push(textLine);
      } else {
        plainLines.push(textLine);
      }
    }

    const nonEmptyGroups = groups.filter((g) => g.items.length > 0);
    let summary: string | undefined;
    if (plainLines.length === 1 && nonEmptyGroups.length === 0 && plainItems.length === 0) {
      summary = plainLines[0];
    } else if (plainLines.length === 1 && !title) {
      summary = plainLines[0];
    } else if (plainLines.length > 0) {
      plainItems.unshift(...plainLines);
    }

    if (nonEmptyGroups.length > 0 || plainItems.length > 0 || summary) {
      return {
        title,
        summary,
        groups: nonEmptyGroups,
        plainItems,
      };
    }
  }

  const fallback = lookupFallbackChangelog(fallbackVersion);
  if (fallback) {
    return fallback;
  }

  return {
    groups: [],
    plainItems: [],
  };
}

export function getUpdateSummaryLine(
  rawNotes?: string | null,
  fallbackVersion?: string
): string {
  const parsed = parseReleaseNotes(rawNotes, fallbackVersion);
  if (parsed.title?.trim()) return parsed.title.trim();
  if (parsed.summary?.trim()) return parsed.summary.trim();
  return "点击「更新内容」查看完整变更，或直接静默升级并重启";
}
