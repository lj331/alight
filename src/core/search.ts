import { pinyin } from "pinyin-pro";
import type { AppEntry, HighlightRange, IndexedApp, SearchMatch } from "../types/command";

/**
 * Builds the pinyin index ONCE per app list load / rescan.
 * Never call this per keystroke or on hotkey press.
 */
export function buildAppIndex(apps: AppEntry[]): IndexedApp[] {
  return apps.map((app) => {
    const chars = Array.from(app.name);
    const hasChinese = /[\u4e00-\u9fa5]/.test(app.name);
    let fullPinyin = "";
    let initials = "";
    const initialCharIndices: number[] = [];
    const charPinyinRanges: Array<{ charIndex: number; start: number; end: number }> = [];

    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const isZh = /[\u4e00-\u9fa5]/.test(ch);
      let token: string;
      if (isZh) {
        token = pinyin(ch, { toneType: "none", v: true }).toLowerCase().replace(/[^a-z0-9]/g, "");
      } else {
        token = ch.toLowerCase();
      }
      const start = fullPinyin.length;
      fullPinyin += token;
      const end = fullPinyin.length;
      charPinyinRanges.push({ charIndex: i, start, end });

      if (isZh && token.length > 0) {
        initials += token[0];
        initialCharIndices.push(i);
      } else if (/[a-zA-Z0-9]/.test(ch)) {
        const prev = i > 0 ? chars[i - 1] : "";
        const isBoundary =
          i === 0 ||
          !/[a-zA-Z0-9]/.test(prev) ||
          (/[a-z]/.test(prev) && /[A-Z]/.test(ch));
        if (isBoundary) {
          initials += ch.toLowerCase();
          initialCharIndices.push(i);
        }
      }
    }

    return {
      ...app,
      nameLower: app.name.toLowerCase(),
      hasChinese,
      fullPinyin,
      initials,
      initialCharIndices,
      charPinyinRanges,
    };
  });
}

function mergeRanges(ranges: HighlightRange[]): HighlightRange[] {
  if (ranges.length <= 1) return ranges;
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const merged: HighlightRange[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr.start <= prev.end) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

function mapPinyinRangeToChars(app: IndexedApp, start: number, end: number): HighlightRange[] {
  const ranges: HighlightRange[] = [];
  for (const seg of app.charPinyinRanges) {
    if (seg.end > start && seg.start < end) {
      ranges.push({ start: seg.charIndex, end: seg.charIndex + 1 });
    }
  }
  return mergeRanges(ranges);
}

function mapInitialsToChars(app: IndexedApp, start: number, len: number): HighlightRange[] {
  const ranges: HighlightRange[] = [];
  for (let i = start; i < start + len && i < app.initialCharIndices.length; i++) {
    const idx = app.initialCharIndices[i];
    ranges.push({ start: idx, end: idx + 1 });
  }
  return mergeRanges(ranges);
}

/**
 * Search priority (high -> low):
 * 1. Exact title prefix
 * 2. initials prefix (e.g. "wx" -> "微信", "gc" -> "Google Chrome")
 * 3. fullPinyin prefix / substring (e.g. "weixin" -> "微信")
 * 4. title substring
 */
export function searchIndexedApps(index: IndexedApp[], rawQuery: string, limit = 30): SearchMatch[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) {
    return index.slice(0, limit).map((app) => ({ app, score: 0, highlights: [] }));
  }

  const compactQuery = query.replace(/\s+/g, "");
  const matches: SearchMatch[] = [];

  for (const app of index) {
    // 1. Title prefix
    if (app.nameLower.startsWith(query)) {
      matches.push({
        app,
        score: 1000 - Math.min(app.name.length, 60),
        highlights: [{ start: 0, end: query.length }],
      });
      continue;
    }

    // 2. Initials prefix (Chinese pinyin initials + English word/camelCase initials)
    if (app.initials.startsWith(compactQuery)) {
      matches.push({
        app,
        score: 850 - Math.min(app.name.length, 60),
        highlights: mapInitialsToChars(app, 0, compactQuery.length),
      });
      continue;
    }

    // 3. Full pinyin prefix
    if (app.fullPinyin.startsWith(compactQuery)) {
      matches.push({
        app,
        score: 760 - Math.min(app.fullPinyin.length, 80),
        highlights: mapPinyinRangeToChars(app, 0, compactQuery.length),
      });
      continue;
    }

    // 3b. Title substring
    const titleIdx = app.nameLower.indexOf(query);
    if (titleIdx >= 0) {
      matches.push({
        app,
        score: 650 - titleIdx * 4 - Math.min(app.name.length, 60),
        highlights: [{ start: titleIdx, end: titleIdx + query.length }],
      });
      continue;
    }

    // 3c. Initials substring
    const firstIdx = app.initials.indexOf(compactQuery);
    if (firstIdx >= 0 && compactQuery.length >= 2) {
      matches.push({
        app,
        score: 520 - firstIdx * 4,
        highlights: mapInitialsToChars(app, firstIdx, compactQuery.length),
      });
      continue;
    }

    // 4. Full pinyin substring
    const pyIdx = app.fullPinyin.indexOf(compactQuery);
    if (pyIdx >= 0 && compactQuery.length >= 2) {
      matches.push({
        app,
        score: 420 - pyIdx * 2,
        highlights: mapPinyinRangeToChars(app, pyIdx, pyIdx + compactQuery.length),
      });
    }
  }

  matches.sort((a, b) => b.score - a.score || a.app.name.localeCompare(b.app.name, "zh-CN"));
  return matches.slice(0, limit);
}

export interface SearchAppsOptions {
  enablePinyin?: boolean;
  limit?: number;
}

/**
 * Searches indexed apps with optional pinyin matching toggle.
 */
export function searchApps(
  index: IndexedApp[],
  rawQuery: string,
  options?: SearchAppsOptions
): SearchMatch[] {
  const limit = options?.limit ?? 30;
  if (options?.enablePinyin !== false) {
    return searchIndexedApps(index, rawQuery, limit);
  }

  const query = rawQuery.trim().toLowerCase();
  if (!query) {
    return index.slice(0, limit).map((app) => ({ app, score: 0, highlights: [] }));
  }

  const matches: SearchMatch[] = [];
  for (const app of index) {
    if (app.nameLower.startsWith(query)) {
      matches.push({
        app,
        score: 1000 - Math.min(app.name.length, 60),
        highlights: [{ start: 0, end: query.length }],
      });
      continue;
    }
    const titleIdx = app.nameLower.indexOf(query);
    if (titleIdx >= 0) {
      matches.push({
        app,
        score: 650 - titleIdx * 4 - Math.min(app.name.length, 60),
        highlights: [{ start: titleIdx, end: titleIdx + query.length }],
      });
    }
  }
  matches.sort((a, b) => b.score - a.score || a.app.name.localeCompare(b.app.name, "zh-CN"));
  return matches.slice(0, limit);
}
