import { searchApps } from "../../core/search";
import type {
  AppShortcutEntry,
  AppUsageEntry,
  AppUsageMap,
  LauncherModule,
  ModuleContext,
  ResultRowModel,
} from "../../core/types";
import type { IndexedApp } from "../../types/command";

const DEFAULT_SHORTCUTS: AppShortcutEntry[] = [
  { id: "mod-app-launcher.wechat", title: "快速启动微信", appPath: "" },
];

export function normalizePathKey(p: string): string {
  return p.trim().replace(/\//g, "\\").toLowerCase();
}

function toEpochMs(ts: number): number {
  return ts < 1e12 ? ts * 1000 : ts;
}

function formatUsageTag(entry?: AppUsageEntry): string | undefined {
  if (!entry || entry.lastUsedAt <= 0) return undefined;
  const diffMs = Math.max(0, Date.now() - toEpochMs(entry.lastUsedAt));
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min}分前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour}时前`;
  const day = Math.floor(hour / 24);
  if (day < 30) return `${day}天前`;
  return "常用";
}

function calcRecencyBoost(entry?: AppUsageEntry): number {
  if (!entry || entry.lastUsedAt <= 0) return 0;
  const ageHours = Math.max(0, (Date.now() - toEpochMs(entry.lastUsedAt)) / 3600000);
  const recency = ageHours < 1 ? 30 : ageHours < 24 ? 18 : ageHours < 168 ? 8 : 2;
  const freq = Math.min(20, (entry.count || 0) * 2);
  return recency + freq;
}

const APP_PREFIXES = ["应用：", "应用:", "app:"];

function parseAppPrefix(raw: string): { isPrefix: boolean; rest: string } {
  const trimmed = raw.trimStart();
  const lower = trimmed.toLowerCase();
  for (const prefix of APP_PREFIXES) {
    if (lower.startsWith(prefix)) {
      return { isPrefix: true, rest: trimmed.slice(prefix.length).trim() };
    }
  }
  return { isPrefix: false, rest: trimmed.trim() };
}

function isWeChatApp(app: IndexedApp): boolean {
  const lower = app.nameLower;
  if (lower.includes("企业")) return false;
  return lower.includes("微信") || lower.includes("wechat") || lower.includes("weixin");
}

export function findWeChatApp(apps: IndexedApp[]): IndexedApp | undefined {
  return (
    apps.find((a) => a.nameLower === "微信" || a.nameLower === "微信 (wechat)") ??
    apps.find((a) => a.nameLower.includes("微信") && !a.nameLower.includes("企业")) ??
    apps.find((a) => isWeChatApp(a))
  );
}

function getConfiguredShortcuts(ctx: ModuleContext): AppShortcutEntry[] {
  const modConfig = ctx.settings.modules["mod-app-launcher"]?.config;
  if (modConfig && "shortcuts" in modConfig) {
    const raw = modConfig.shortcuts;
    if (Array.isArray(raw)) {
      return raw.filter(
        (item): item is AppShortcutEntry =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as AppShortcutEntry).id === "string" &&
          typeof (item as AppShortcutEntry).title === "string" &&
          typeof (item as AppShortcutEntry).appPath === "string"
      );
    }
    return [];
  }
  return DEFAULT_SHORTCUTS;
}

function resolveShortcutApp(
  sc: AppShortcutEntry,
  apps: IndexedApp[]
): IndexedApp | undefined {
  if (sc.appPath.trim()) {
    const targetKey = normalizePathKey(sc.appPath);
    return apps.find((a) => normalizePathKey(a.path) === targetKey);
  }
  if (sc.id === "mod-app-launcher.wechat") {
    return findWeChatApp(apps);
  }
  return undefined;
}

export function formatPinnedTagText(_entry?: AppUsageEntry): string {
  return "置顶";
}

function buildShortcutMap(
  apps: IndexedApp[],
  ctx: ModuleContext
): {
  shortcuts: AppShortcutEntry[];
  pathToShortcut: Map<string, { commandId: string; hotkey: string }>;
} {
  const shortcuts = getConfiguredShortcuts(ctx);
  const pathToShortcut = new Map<string, { commandId: string; hotkey: string }>();
  for (const sc of shortcuts) {
    if (!ctx.isCommandEnabled(sc.id)) continue;
    const targetApp = resolveShortcutApp(sc, apps);
    if (!targetApp) continue;
    const key = normalizePathKey(targetApp.path);
    if (!pathToShortcut.has(key)) {
      pathToShortcut.set(key, {
        commandId: sc.id,
        hotkey: ctx.getHotkey(sc.id),
      });
    }
  }
  return { shortcuts, pathToShortcut };
}

export function sortAndTagPinnedAppRows(
  rows: ResultRowModel[],
  pinnedIds: string[],
  usage: AppUsageMap
): ResultRowModel[] {
  if (rows.length === 0 || pinnedIds.length === 0) return rows;
  const pinnedSet = new Set(pinnedIds.map(normalizePathKey).filter(Boolean));
  if (pinnedSet.size === 0) return rows;

  const isPinnedAppRow = (row: ResultRowModel): boolean =>
    row.id.startsWith("app:") &&
    Boolean(row.subtitle) &&
    pinnedSet.has(normalizePathKey(row.subtitle!));

  const mapped = rows.map((row) => {
    if (!isPinnedAppRow(row)) return row;
    const entry = usage[normalizePathKey(row.subtitle!)];
    return {
      ...row,
      tagText: formatPinnedTagText(entry),
    };
  });

  // Strict transitive tiers: explicit non-app alias/prefix (>=1100) > pinned apps > other rows
  const getTier = (row: ResultRowModel): number => {
    if (isPinnedAppRow(row)) return 2;
    if (!row.id.startsWith("app:") && row.score >= 1100) return 3;
    return 1;
  };

  mapped.sort((a, b) => {
    const tierDiff = getTier(b) - getTier(a);
    if (tierDiff !== 0) return tierDiff;
    return b.score - a.score;
  });

  return mapped;
}

export function buildEmptyDashboardApps(
  apps: IndexedApp[],
  usage: AppUsageMap,
  pinnedIds: string[],
  ctx: ModuleContext,
  limit = 5
): ResultRowModel[] {
  if (apps.length === 0 || limit <= 0) return [];

  const { shortcuts, pathToShortcut } = buildShortcutMap(apps, ctx);
  const appByPathKey = new Map<string, IndexedApp>();
  for (const app of apps) {
    const key = normalizePathKey(app.path);
    if (key && !appByPathKey.has(key)) {
      appByPathKey.set(key, app);
    }
  }

  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const ordered: Array<{
    app: IndexedApp;
    entry?: AppUsageEntry;
    isPinned: boolean;
  }> = [];

  for (const rawPin of pinnedIds) {
    if (ordered.length >= limit) break;
    const key = normalizePathKey(rawPin);
    if (!key || seenKeys.has(key)) continue;
    const app = appByPathKey.get(key);
    if (!app || seenIds.has(app.id)) continue;
    seenIds.add(app.id);
    seenKeys.add(key);
    ordered.push({ app, entry: usage[key], isPinned: true });
  }

  if (ordered.length < limit) {
    const mruApps: Array<{ app: IndexedApp; entry: AppUsageEntry; key: string }> = [];
    for (const app of apps) {
      const key = normalizePathKey(app.path);
      if (!key || seenKeys.has(key) || seenIds.has(app.id)) continue;
      const entry = usage[key];
      if (entry && entry.lastUsedAt > 0) {
        mruApps.push({ app, entry, key });
      }
    }
    mruApps.sort(
      (a, b) => toEpochMs(b.entry.lastUsedAt) - toEpochMs(a.entry.lastUsedAt)
    );
    for (const item of mruApps) {
      if (ordered.length >= limit) break;
      if (seenIds.has(item.app.id) || seenKeys.has(item.key)) continue;
      seenIds.add(item.app.id);
      seenKeys.add(item.key);
      ordered.push({ app: item.app, entry: item.entry, isPinned: false });
    }
  }

  if (ordered.length === 0) {
    for (const sc of shortcuts) {
      if (ordered.length >= limit) break;
      if (!ctx.isCommandEnabled(sc.id)) continue;
      const app = resolveShortcutApp(sc, apps);
      if (!app || seenIds.has(app.id)) continue;
      const key = normalizePathKey(app.path);
      if (seenKeys.has(key)) continue;
      seenIds.add(app.id);
      seenKeys.add(key);
      ordered.push({ app, entry: usage[key], isPinned: false });
    }
    for (const app of apps) {
      if (ordered.length >= limit) break;
      const key = normalizePathKey(app.path);
      if (seenIds.has(app.id) || seenKeys.has(key)) continue;
      seenIds.add(app.id);
      seenKeys.add(key);
      ordered.push({ app, entry: usage[key], isPinned: false });
    }
  }

  return ordered.map((item, idx) => {
    const key = normalizePathKey(item.app.path);
    const scMeta = pathToShortcut.get(key);
    return appToRow(item.app, 100 - idx, [], ctx, {
      commandId: scMeta?.commandId,
      hotkey: scMeta?.hotkey,
      usageEntry: item.entry,
      isPinned: item.isPinned,
      pinnedTagOnly: item.isPinned,
    });
  });
}

function appToRow(
  app: IndexedApp,
  score: number,
  highlights: ResultRowModel["highlights"],
  ctx: ModuleContext,
  options?: {
    commandId?: string;
    hotkey?: string;
    usageEntry?: AppUsageEntry;
    isPinned?: boolean;
    pinnedTagOnly?: boolean;
  }
): ResultRowModel {
  const isWeChat = isWeChatApp(app);
  const usageTag = formatUsageTag(options?.usageEntry);
  const sourceTag =
    app.source === "user"
      ? "用户应用"
      : app.source === "custom"
      ? "自定义"
      : "系统应用";
  const tagText = options?.isPinned ? "置顶" : usageTag ?? sourceTag;

  return {
    id: `app:${app.id}`,
    moduleId: "mod-app-launcher",
    commandId: options?.commandId,
    title: app.name,
    subtitle: app.path,
    score,
    highlights,
    icon: "mod-app-launcher",
    iconDataUrl: app.iconDataUrl,
    iconIsMonochrome: app.iconIsMonochrome,
    tagText,
    hotkey: options?.hotkey || undefined,
    primaryActionLabel: "打开",
    secondaryActionLabel: "打开目录",
    shiftActionLabel: isWeChat ? "强制新开" : "复制路径",
    onPrimaryAction: async () => {
      await ctx.hideLauncher();
      try {
        await ctx.invokeNative("launch_app", { path: app.path });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.log("error", `启动应用失败（${app.name}）：${msg}`);
        ctx.showHud(`启动应用失败：${msg}`, "warn");
      }
    },
    onSecondaryAction: async () => {
      await ctx.hideLauncher();
      try {
        await ctx.invokeNative("open_in_arke_or_explorer", {
          path: app.path,
          selectFile: true,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.log("error", `打开所在目录失败（${app.name}）：${msg}`);
        ctx.showHud(`打开所在目录失败：${msg}`, "warn");
      }
    },
    onShiftAction: isWeChat
      ? async () => {
          await ctx.hideLauncher();
          try {
            await ctx.invokeNative("launch_app", {
              path: app.path,
              forceNew: true,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            ctx.log("error", `强制新开微信失败：${msg}`);
            ctx.showHud(`强制新开失败：${msg}`, "warn");
          }
        }
      : async () => {
          await ctx.copyAndHide(app.path, `已复制路径：${app.name}`);
        },
  };
}

export const appLauncherModule: LauncherModule = {
  manifest: {
    id: "mod-app-launcher",
    name: "应用启动",
    description: "通过拼音首字母、全拼和英文缩写快速查找并打开本机应用",
    group: "builtin",
    icon: "mod-app-launcher",
    accent: "#38bdf8",
    defaultEnabled: true,
    commands: [
      {
        id: "mod-app-launcher.wechat",
        title: "快速启动微信",
        subtitle: "通过快捷键或别名直达微信 / 企业微信",
        icon: "cmd-add",
        defaultEnabled: true,
        defaultAlias: "wx",
        hotkeyScope: "global",
        defaultHotkey: "Alt+W",
      },
    ],
    settingsSchema: [
      {
        key: "enablePinyin",
        label: "启用拼音首字母与全拼检索",
        description: "关闭后仅匹配应用名称原文",
        type: "toggle",
        defaultValue: true,
      },
      {
        key: "openFolderWithArke",
        label: "使用 Arke 打开所在目录",
        description: "开启后使用辅助操作时，优先用 Arke 打开文件位置",
        type: "toggle",
        defaultValue: true,
      },
      {
        key: "customDirs",
        label: "额外扫描目录",
        description: "除开始菜单外，还要扫描哪些文件夹里的快捷方式或程序",
        type: "path-list",
        defaultValue: [],
        placeholder: "输入目录路径，例如 D:\\PortableApps",
      },
      {
        key: "rescanApps",
        label: "重新扫描开始菜单应用",
        type: "action-button",
        actionId: "rescan_apps",
      },
    ],
  },

  queryItemsSync(query, ctx) {
    const apps = ctx.getApps();
    if (apps.length === 0) return [];

    const enablePinyin = ctx.getConfig<boolean>("enablePinyin", true);
    const usage = ctx.getAppUsage();
    const { shortcuts, pathToShortcut } = buildShortcutMap(apps, ctx);

    const { isPrefix: isAppPrefix, rest: appQuery } = parseAppPrefix(query);
    const trimmed = appQuery;
    if (!trimmed) {
      const mruApps: Array<{ app: IndexedApp; entry: AppUsageEntry }> = [];
      for (const app of apps) {
        const entry = usage[normalizePathKey(app.path)];
        if (entry && entry.lastUsedAt > 0) {
          mruApps.push({ app, entry });
        }
      }
      mruApps.sort((a, b) => toEpochMs(b.entry.lastUsedAt) - toEpochMs(a.entry.lastUsedAt));

      const seenIds = new Set<string>();
      const ordered: Array<{ app: IndexedApp; entry?: AppUsageEntry }> = [];

      for (const item of mruApps) {
        if (ordered.length >= 12) break;
        if (seenIds.has(item.app.id)) continue;
        seenIds.add(item.app.id);
        ordered.push(item);
      }

      for (const sc of shortcuts) {
        if (ordered.length >= 12) break;
        if (!ctx.isCommandEnabled(sc.id)) continue;
        const app = resolveShortcutApp(sc, apps);
        if (!app || seenIds.has(app.id)) continue;
        seenIds.add(app.id);
        ordered.push({ app, entry: usage[normalizePathKey(app.path)] });
      }

      for (const app of apps) {
        if (ordered.length >= 12) break;
        if (seenIds.has(app.id)) continue;
        seenIds.add(app.id);
        ordered.push({ app, entry: usage[normalizePathKey(app.path)] });
      }

      const emptyBaseScore = isAppPrefix ? 1200 : 100;
      return ordered.map((item, idx) => {
        const scMeta = pathToShortcut.get(normalizePathKey(item.app.path));
        return appToRow(item.app, emptyBaseScore - idx, [], ctx, {
          commandId: scMeta?.commandId,
          hotkey: scMeta?.hotkey,
          usageEntry: item.entry,
        });
      });
    }

    const matches = searchApps(apps, trimmed, {
      enablePinyin,
      limit: 20,
    });

    const rowsByAppId = new Map<string, ResultRowModel>();
    const prefixBoost = isAppPrefix ? 1200 : 0;
    for (const m of matches) {
      const key = normalizePathKey(m.app.path);
      const entry = usage[key];
      const scMeta = pathToShortcut.get(key);
      const boostedScore = m.score + calcRecencyBoost(entry) + prefixBoost;
      rowsByAppId.set(
        m.app.id,
        appToRow(m.app, boostedScore, m.highlights, ctx, {
          commandId: scMeta?.commandId,
          hotkey: scMeta?.hotkey,
          usageEntry: entry,
        })
      );
    }

    const lowerQuery = trimmed.toLowerCase();
    for (const sc of shortcuts) {
      if (!ctx.isCommandEnabled(sc.id)) continue;
      const defaultAlias = sc.id === "mod-app-launcher.wechat" ? "wx" : "";
      const alias = ctx.getCommandAlias(sc.id, defaultAlias).trim().toLowerCase();
      if (!alias || lowerQuery !== alias) continue;

      const targetApp = resolveShortcutApp(sc, apps);
      const hotkey = ctx.getHotkey(sc.id);
      if (targetApp) {
        const existing = rowsByAppId.get(targetApp.id);
        if (existing) {
          existing.score = Math.max(existing.score, 1100);
          existing.commandId = sc.id;
          if (hotkey) existing.hotkey = hotkey;
        } else {
          rowsByAppId.set(
            targetApp.id,
            appToRow(targetApp, 1100, [], ctx, {
              commandId: sc.id,
              hotkey,
              usageEntry: usage[normalizePathKey(targetApp.path)],
            })
          );
        }
      } else if (sc.appPath.trim()) {
        // Configured appPath that isn't in scanned apps list yet
        const syntheticId = `shortcut:${sc.id}`;
        rowsByAppId.set(syntheticId, {
          id: syntheticId,
          moduleId: "mod-app-launcher",
          commandId: sc.id,
          title: sc.title,
          subtitle: sc.appPath,
          score: 1100,
          icon: "mod-app-launcher",
          tagText: "快捷启动",
          hotkey: hotkey || undefined,
          primaryActionLabel: "打开",
          shiftActionLabel: "复制路径",
          onPrimaryAction: async () => {
            await ctx.hideLauncher();
            try {
              await ctx.invokeNative("launch_app", { path: sc.appPath });
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              ctx.log("error", `启动应用失败（${sc.title}）：${msg}`);
              ctx.showToast(`启动应用失败：${msg}`, true);
            }
          },
          onShiftAction: async () => {
            await ctx.copyAndHide(sc.appPath, `已复制路径：${sc.title}`);
          },
        });
      }
    }

    const rows = Array.from(rowsByAppId.values());
    rows.sort((a, b) => b.score - a.score);
    return rows;
  },

  async executeCommand(commandId, _arg, ctx) {
    const shortcuts = getConfiguredShortcuts(ctx);
    const sc = shortcuts.find((item) => item.id === commandId);
    if (!sc) {
      ctx.showToast("未找到对应的应用快捷启动配置", true);
      return;
    }

    if (sc.appPath.trim()) {
      await ctx.hideLauncher();
      try {
        await ctx.invokeNative("launch_app", { path: sc.appPath });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.log("error", `启动「${sc.title}」失败：${msg}`);
        ctx.showToast(`启动「${sc.title}」失败：${msg}`, true);
      }
      return;
    }

    if (commandId === "mod-app-launcher.wechat") {
      const wechat = findWeChatApp(ctx.getApps());
      if (!wechat) {
        ctx.showToast("未找到微信或企业微信，请先检查是否已安装", true);
        return;
      }
      await ctx.hideLauncher();
      try {
        await ctx.invokeNative("launch_app", { path: wechat.path });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.log("error", `启动微信失败：${msg}`);
        ctx.showToast(`启动微信失败：${msg}`, true);
      }
      return;
    }

    ctx.showToast(`快捷命令「${sc.title}」未配置目标程序路径`, true);
  },
};
