export interface AppEntry {
  id: string;
  name: string;
  path: string;
  source: "user" | "common" | "custom";
  iconDataUrl: string | null;
  iconIsMonochrome?: boolean;
}

export interface IndexedApp extends AppEntry {
  nameLower: string;
  hasChinese: boolean;
  fullPinyin: string;
  /** Word/character initials including English word boundaries and camelCase */
  initials: string;
  initialCharIndices: number[];
  /** Per-character start/end offsets inside fullPinyin for highlight mapping */
  charPinyinRanges: Array<{ charIndex: number; start: number; end: number }>;
}

export interface HighlightRange {
  start: number;
  end: number;
}

export interface SearchMatch {
  app: IndexedApp;
  score: number;
  highlights: HighlightRange[];
}

export type WindowMaterial = "mica" | "acrylic" | "solid";

export type CalcResult =
  | {
      status: "ok";
      expression: string;
      rawValue: string;
      displayValue: string;
    }
  | {
      status: "incomplete";
      expression: string;
      message: string;
    }
  | {
      status: "error";
      expression: string;
      message: string;
    };

export interface CalcHistoryItem {
  id: string;
  expression: string;
  rawValue: string;
  displayValue: string;
  time: string;
}
