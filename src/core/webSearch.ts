export interface WebSearchEngine {
  prefix: string;
  label: string;
  subtitle: string;
  urlTemplate: string;
  color: string;
  badgeText: string;
}

export const WEB_SEARCH_ENGINES: WebSearchEngine[] = [
  {
    prefix: "g",
    label: "Google 搜索",
    subtitle: "使用 Google 网页搜索",
    urlTemplate: "https://www.google.com/search?q={query}",
    color: "#4285F4",
    badgeText: "G",
  },
  {
    prefix: "b",
    label: "哔哩哔哩",
    subtitle: "在 B 站搜索视频与UP主",
    urlTemplate: "https://search.bilibili.com/all?keyword={query}",
    color: "#FB7299",
    badgeText: "B",
  },
  {
    prefix: "gh",
    label: "GitHub 搜索",
    subtitle: "搜索开源仓库与代码",
    urlTemplate: "https://github.com/search?q={query}",
    color: "#6E7681",
    badgeText: "GH",
  },
];

export interface WebPrefixMatch {
  engine: WebSearchEngine;
  query: string;
  /** True when user typed exact prefix without keyword yet (supports Tab completion) */
  isBarePrefix: boolean;
  url: string;
}

export function buildSearchUrl(engine: WebSearchEngine, query: string): string {
  return engine.urlTemplate.replace("{query}", encodeURIComponent(query.trim()));
}

export function parseWebPrefixWithEngines(
  rawInput: string,
  engines: WebSearchEngine[]
): WebPrefixMatch | null {
  const trimmedStart = rawInput.trimStart();
  if (!trimmedStart) return null;

  for (const engine of engines) {
    const prefix = engine.prefix.trim().toLowerCase();
    if (!prefix) continue;
    const lower = trimmedStart.toLowerCase();
    if (lower === prefix) {
      return {
        engine,
        query: "",
        isBarePrefix: true,
        url: buildSearchUrl(engine, ""),
      };
    }
    if (lower.startsWith(`${prefix} `)) {
      const query = trimmedStart.slice(prefix.length + 1).trim();
      return {
        engine,
        query,
        isBarePrefix: false,
        url: buildSearchUrl(engine, query),
      };
    }
  }
  return null;
}

export function parseWebPrefix(rawInput: string): WebPrefixMatch | null {
  return parseWebPrefixWithEngines(rawInput, WEB_SEARCH_ENGINES);
}

export function buildFallbackWebSearch(query: string): {
  engine: WebSearchEngine;
  query: string;
  url: string;
} {
  const engine = WEB_SEARCH_ENGINES[0];
  return {
    engine,
    query: query.trim(),
    url: buildSearchUrl(engine, query),
  };
}
