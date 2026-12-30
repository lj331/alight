import type { LauncherModule, ModuleContext, ResultRowModel } from "../../core/types";

export interface RecentFileEntry {
  name: string;
  path: string;
  folder: boolean;
  source: "recent" | "desktop" | "documents" | "downloads" | string;
  modifiedMs: number;
  ext: string;
}

const RECENT_PREFIXES = ["最近：", "最近:", "文件：", "文件:", "recent:", "file:"];

let cachedFiles: RecentFileEntry[] = [];
let cacheLoadedAt = 0;

export function setRecentFilesCacheForTest(files: RecentFileEntry[]): void {
  cachedFiles = files.slice();
  cacheLoadedAt = Date.now();
}

export function parseRecentFilesQuery(
  raw: string,
  customAlias?: string
): { isPrefix: boolean; rest: string } {
  const trimmed = raw.trimStart();
  const lower = trimmed.toLowerCase();
  for (const prefix of RECENT_PREFIXES) {
    if (lower.startsWith(prefix)) {
      return { isPrefix: true, rest: trimmed.slice(prefix.length).trim() };
    }
  }
  if (customAlias) {
    if (lower === customAlias) return { isPrefix: true, rest: "" };
    if (
      lower.startsWith(`${customAlias}:`) ||
      lower.startsWith(`${customAlias}：`) ||
      lower.startsWith(`${customAlias} `)
    ) {
      return { isPrefix: true, rest: trimmed.slice(customAlias.length + 1).trim() };
    }
  }
  return { isPrefix: false, rest: trimmed.trim() };
}

function sourceLabel(source: string): string {
  switch (source) {
    case "desktop":
      return "桌面";
    case "documents":
      return "文档";
    case "downloads":
      return "下载";
    default:
      return "最近";
  }
}

function formatRelativeTime(modifiedMs: number): string {
  if (!modifiedMs || modifiedMs <= 0) return "";
  const diffMin = Math.max(0, Math.floor((Date.now() - modifiedMs) / 60000));
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours} 小时前`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays} 天前`;
  return "较早";
}

function fileToRow(
  entry: RecentFileEntry,
  score: number,
  ctx: ModuleContext
): ResultRowModel {
  const rel = formatRelativeTime(entry.modifiedMs);
  const src = sourceLabel(entry.source);
  const subtitle = rel ? `${src} · ${rel}` : src;

  return {
    id: `recent:${entry.path.toLowerCase()}`,
    moduleId: "mod-recent-files",
    commandId: "mod-recent-files.open",
    title: entry.name,
    subtitle,
    score,
    icon: entry.folder ? "cmd-folder" : "mod-recent-files",
    badgeColor: "#34d399",
    tagText: entry.folder ? "文件夹" : "最近文件",
    primaryActionLabel: "打开",
    secondaryActionLabel: "打开目录",
    shiftActionLabel: "复制路径",
    onPrimaryAction: async () => {
      await ctx.hideLauncher();
      try {
        await ctx.invokeNative("launch_recent_file", { path: entry.path });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.showHud(`打开文件失败：${msg}`, "warn");
      }
    },
    onSecondaryAction: async () => {
      await ctx.hideLauncher();
      try {
        await ctx.invokeNative("reveal_recent_file", { path: entry.path });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.showHud(`打开目录失败：${msg}`, "warn");
      }
    },
    onShiftAction: async () => {
      await ctx.copyAndHide(entry.path, `已复制路径：${entry.name}`);
    },
  };
}

function filterFiles(
  files: RecentFileEntry[],
  rest: string
): Array<{ entry: RecentFileEntry; score: number }> {
  const q = rest.trim().toLowerCase();
  if (!q) {
    return files.slice(0, 12).map((entry, idx) => ({
      entry,
      score: 1210 - idx,
    }));
  }

  const isExtFilter = q.startsWith(".") && q.length >= 2;
  const out: Array<{ entry: RecentFileEntry; score: number }> = [];

  for (const entry of files) {
    const nameLower = entry.name.toLowerCase();
    if (isExtFilter) {
      if (entry.ext === q || nameLower.endsWith(q)) {
        out.push({ entry, score: 560 });
      }
      continue;
    }
    if (nameLower.startsWith(q)) {
      out.push({ entry, score: 620 });
    } else if (nameLower.includes(q)) {
      out.push({ entry, score: 480 });
    }
  }

  out.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.entry.modifiedMs - a.entry.modifiedMs;
  });
  return out;
}

function buildRows(
  files: RecentFileEntry[],
  query: string,
  ctx: ModuleContext,
  customAlias?: string
): ResultRowModel[] {
  const { isPrefix, rest } = parseRecentFilesQuery(query, customAlias);
  if (!isPrefix && rest.length < 2) {
    return [];
  }

  const matched = filterFiles(files, rest);
  if (matched.length === 0) {
    return [];
  }

  if (isPrefix) {
    return matched.slice(0, 15).map((m, idx) =>
      fileToRow(m.entry, 1220 - idx, ctx)
    );
  }

  const primary = fileToRow(matched[0].entry, matched[0].score, ctx);
  if (matched.length >= 2) {
    primary.children = matched
      .slice(1, 9)
      .map((m) => fileToRow(m.entry, m.score, ctx));
  }
  return [primary];
}

export const recentFilesModule: LauncherModule = {
  manifest: {
    id: "mod-recent-files",
    name: "最近文件",
    description: "轻量检索最近打开记录及桌面、文档、下载顶层文件，支持「最近：」「文件：.pdf」",
    group: "builtin",
    icon: "mod-recent-files",
    accent: "#34d399",
    defaultEnabled: true,
    commands: [
      {
        id: "mod-recent-files.open",
        title: "浏览最近文件",
        subtitle: "在搜索框预填「最近：」快速打开最近文档",
        icon: "mod-recent-files",
        defaultEnabled: true,
        hotkeyScope: "global",
        defaultHotkey: "",
      },
    ],
    settingsSchema: [],
  },

  async onInit(ctx) {
    try {
      const list = await ctx.invokeNative<RecentFileEntry[]>("list_recent_files", {
        refresh: false,
      });
      if (Array.isArray(list)) {
        cachedFiles = list;
        cacheLoadedAt = Date.now();
      }
    } catch {
      // ignore initial scan failure
    }
  },

  queryItemsSync(query, ctx) {
    if (!ctx.isCommandEnabled("mod-recent-files.open")) return [];
    if (cachedFiles.length === 0) return [];
    const customAlias = ctx
      .getCommandAlias("mod-recent-files.open")
      .trim()
      .toLowerCase();
    return buildRows(cachedFiles, query, ctx, customAlias || undefined);
  },

  canRunAsync(query, ctx) {
    if (!ctx.isCommandEnabled("mod-recent-files.open")) return false;
    const customAlias = ctx
      .getCommandAlias("mod-recent-files.open")
      .trim()
      .toLowerCase();
    const { isPrefix } = parseRecentFilesQuery(query, customAlias || undefined);
    return isPrefix;
  },

  async queryItemsAsync(query, signal, ctx) {
    if (!ctx.isCommandEnabled("mod-recent-files.open") || signal.aborted) return [];
    const customAlias = ctx
      .getCommandAlias("mod-recent-files.open")
      .trim()
      .toLowerCase();
    const shouldRefresh = cacheLoadedAt === 0 || Date.now() - cacheLoadedAt > 15_000;
    try {
      const fresh = await ctx.invokeNative<RecentFileEntry[]>("list_recent_files", {
        refresh: shouldRefresh,
      });
      if (signal.aborted || !Array.isArray(fresh)) return [];
      cachedFiles = fresh;
      cacheLoadedAt = Date.now();
      return buildRows(cachedFiles, query, ctx, customAlias || undefined);
    } catch {
      return [];
    }
  },

  async executeCommand(commandId, _arg, ctx) {
    if (commandId === "mod-recent-files.open") {
      await ctx.showLauncher();
      ctx.prefillQuery("最近：");
    }
  },
};
