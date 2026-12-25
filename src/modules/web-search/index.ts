import {
  buildSearchUrl,
  parseWebPrefixWithEngines,
  type WebSearchEngine,
} from "../../core/webSearch";
import type { LauncherModule, ModuleContext } from "../../core/types";

interface BoundEngine {
  commandId?: string;
  engine: WebSearchEngine;
}

export interface ConfiguredWebEngine {
  id: string;
  prefix: string;
  label: string;
  subtitle?: string;
  url: string;
  color: string;
  badgeText: string;
  enabled: boolean;
}

export const DEFAULT_WEB_ENGINES: ConfiguredWebEngine[] = [
  {
    id: "mod-web-search.google",
    prefix: "g",
    label: "Google 搜索",
    subtitle: "前缀触发或快捷键预填 Google 搜索框",
    url: "https://www.google.com/search?q={query}",
    color: "#4285f4",
    badgeText: "G",
    enabled: true,
  },
  {
    id: "mod-web-search.bilibili",
    prefix: "b",
    label: "哔哩哔哩搜索",
    subtitle: "前缀触发或快捷键预填 B 站搜索框",
    url: "https://search.bilibili.com/all?keyword={query}",
    color: "#fb7299",
    badgeText: "B",
    enabled: true,
  },
  {
    id: "mod-web-search.github",
    prefix: "gh",
    label: "GitHub 搜索",
    subtitle: "前缀触发或快捷键预填 GitHub 搜索框",
    url: "https://github.com/search?q={query}",
    color: "#8b949e",
    badgeText: "GH",
    enabled: true,
  },
];

export function resolveConfiguredEngineId(rec: {
  id?: unknown;
  commandId?: unknown;
  prefix?: unknown;
}): string {
  if (typeof rec.commandId === "string" && rec.commandId.trim()) {
    return rec.commandId.trim();
  }
  if (typeof rec.id === "string" && rec.id.trim()) {
    const trimmed = rec.id.trim();
    return trimmed.startsWith("mod-web-search.")
      ? trimmed
      : `mod-web-search.custom_${trimmed}`;
  }
  const p = typeof rec.prefix === "string" ? rec.prefix.trim().toLowerCase() : "";
  if (p === "g") return "mod-web-search.google";
  if (p === "b") return "mod-web-search.bilibili";
  if (p === "gh") return "mod-web-search.github";
  return `mod-web-search.custom_${p}`;
}

export function normalizeConfiguredEngines(raw: unknown): ConfiguredWebEngine[] {
  if (!Array.isArray(raw)) {
    return DEFAULT_WEB_ENGINES.map((e) => ({ ...e }));
  }
  const out: ConfiguredWebEngine[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.prefix !== "string" || typeof rec.label !== "string") {
      continue;
    }
    const prefix = rec.prefix.trim();
    const label = rec.label.trim();
    const url =
      typeof rec.urlTemplate === "string" && rec.urlTemplate.trim()
        ? rec.urlTemplate.trim()
        : typeof rec.url === "string" && rec.url.trim()
        ? rec.url.trim()
        : "";
    if (!prefix || !label || !url) continue;
    const id = resolveConfiguredEngineId(rec);
    const defaultMatch = DEFAULT_WEB_ENGINES.find((d) => d.id === id);
    out.push({
      id,
      prefix,
      label,
      subtitle:
        typeof rec.subtitle === "string" && rec.subtitle.trim()
          ? rec.subtitle.trim()
          : defaultMatch?.subtitle ?? `使用 ${label} 搜索`,
      url,
      color:
        typeof rec.color === "string" && rec.color.trim()
          ? rec.color.trim()
          : defaultMatch?.color ?? "#38bdf8",
      badgeText:
        typeof rec.badgeText === "string" && rec.badgeText.trim()
          ? rec.badgeText.trim()
          : defaultMatch?.badgeText ?? prefix.slice(0, 2).toUpperCase(),
      enabled: rec.enabled !== false,
    });
  }
  return out;
}

function resolveActiveEngines(ctx: ModuleContext): BoundEngine[] {
  const modConfig = ctx.settings.modules["mod-web-search"]?.config;
  const configured =
    modConfig && "engines" in modConfig
      ? normalizeConfiguredEngines(modConfig.engines)
      : DEFAULT_WEB_ENGINES;

  const result: BoundEngine[] = [];
  const seenPrefixes = new Set<string>();

  for (const eng of configured) {
    if (eng.enabled === false) continue;
    if (!ctx.isCommandEnabled(eng.id)) continue;

    const effectivePrefix = ctx.getCommandAlias(eng.id, eng.prefix).trim();
    if (!effectivePrefix) continue;
    const key = effectivePrefix.toLowerCase();
    if (seenPrefixes.has(key)) continue;
    seenPrefixes.add(key);

    result.push({
      commandId: eng.id,
      engine: {
        prefix: effectivePrefix,
        label: eng.label,
        subtitle: eng.subtitle || `使用 ${eng.label} 搜索`,
        urlTemplate: eng.url,
        color: eng.color,
        badgeText:
          eng.id.startsWith("mod-web-search.custom_")
            ? effectivePrefix.slice(0, 2).toUpperCase()
            : eng.badgeText,
      },
    });
  }

  return result;
}

export const webSearchModule: LauncherModule = {
  manifest: {
    id: "mod-web-search",
    name: "网页搜索",
    description: "输入简短前缀直达常用搜索引擎，未命中本地结果时自动提供默认网页搜索",
    group: "builtin",
    icon: "mod-web-search",
    accent: "#60a5fa",
    defaultEnabled: true,
    commands: [
      {
        id: "mod-web-search.google",
        title: "Google 搜索",
        subtitle: "前缀触发或快捷键预填 Google 搜索框",
        icon: "G",
        defaultEnabled: true,
        defaultAlias: "g",
        hotkeyScope: "global",
        defaultHotkey: "Alt+G",
      },
      {
        id: "mod-web-search.bilibili",
        title: "哔哩哔哩搜索",
        subtitle: "前缀触发或快捷键预填 B 站搜索框",
        icon: "B",
        defaultEnabled: true,
        defaultAlias: "b",
        hotkeyScope: "global",
        defaultHotkey: "Alt+B",
      },
      {
        id: "mod-web-search.github",
        title: "GitHub 搜索",
        subtitle: "前缀触发或快捷键预填 GitHub 搜索框",
        icon: "GH",
        defaultEnabled: true,
        defaultAlias: "gh",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
    ],
    settingsSchema: [
      {
        key: "fallbackEnabled",
        label: "未找到本地结果时启用默认网页搜索",
        description: "未匹配到本机应用或命令时，在列表底部显示默认网页搜索入口",
        type: "toggle",
        defaultValue: true,
      },
      {
        key: "fallbackPrefix",
        label: "默认网页搜索使用的引擎前缀",
        description: "填写默认网页搜索使用的引擎前缀（默认 g）",
        type: "text",
        defaultValue: "g",
        placeholder: "例如 g",
      },
    ],
  },

  queryItemsSync(query, ctx) {
    const active = resolveActiveEngines(ctx);
    if (active.length === 0) return [];

    const match = parseWebPrefixWithEngines(
      query,
      active.map((a) => a.engine)
    );
    if (!match) return [];

    const bound = active.find(
      (a) => a.engine.prefix.toLowerCase() === match.engine.prefix.toLowerCase()
    );
    const hotkey = bound?.commandId ? ctx.getHotkey(bound.commandId) : "";

    const title = match.isBarePrefix
      ? `${match.engine.label} · 按 Tab 或输入关键词`
      : `在 ${match.engine.label} 中搜索「${match.query}」`;

    return [
      {
        id: `web:${match.engine.prefix}:${match.query}`,
        moduleId: "mod-web-search",
        commandId: bound?.commandId,
        title,
        subtitle: match.isBarePrefix
          ? match.engine.subtitle
          : match.url,
        score: 1200,
        icon: "cmd-globe",
        badgeText: match.engine.badgeText,
        badgeColor: match.engine.color,
        tagText: "网页搜索",
        hotkey: hotkey || undefined,
        primaryActionLabel: match.isBarePrefix ? "补全前缀" : "打开网页",
        shiftActionLabel: "复制链接",
        onPrimaryAction: async () => {
          if (match.isBarePrefix || !match.query) {
            ctx.prefillQuery(`${match.engine.prefix} `);
            return;
          }
          await ctx.hideLauncher();
          try {
            await ctx.invokeNative("open_url", { url: match.url });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            ctx.log("error", `打开网页失败：${msg}`);
            ctx.showToast(`打开网页失败：${msg}`, true);
          }
        },
        onShiftAction: async () => {
          await ctx.copyAndHide(match.url, "已复制搜索链接");
        },
      },
    ];
  },

  queryFallback(query, ctx) {
    const fallbackEnabled = ctx.getConfig<boolean>("fallbackEnabled", true);
    if (!fallbackEnabled) return null;

    const trimmed = query.trim();
    if (!trimmed) return null;

    const active = resolveActiveEngines(ctx);
    if (active.length === 0) return null;
    const fallbackPrefix = ctx
      .getConfig<string>("fallbackPrefix", "g")
      .trim()
      .toLowerCase();

    const chosen =
      active.find((a) => a.engine.prefix.toLowerCase() === fallbackPrefix) ??
      active[0];

    const url = buildSearchUrl(chosen.engine, trimmed);

    return {
      id: `web-fallback:${chosen.engine.prefix}:${trimmed}`,
      moduleId: "mod-web-search",
      commandId: chosen.commandId,
      title: `使用 ${chosen.engine.label} 搜索「${trimmed}」`,
      subtitle: url,
      score: 10,
      icon: "cmd-globe",
      badgeText: chosen.engine.badgeText,
      badgeColor: chosen.engine.color,
      tagText: "网页搜索",
      primaryActionLabel: "搜索",
      shiftActionLabel: "复制链接",
      onPrimaryAction: async () => {
        await ctx.hideLauncher();
        try {
          await ctx.invokeNative("open_url", { url });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          ctx.log("error", `打开网页失败：${msg}`);
          ctx.showToast(`打开网页失败：${msg}`, true);
        }
      },
      onShiftAction: async () => {
        await ctx.copyAndHide(url, "已复制搜索链接");
      },
    };
  },

  async executeCommand(commandId, arg, ctx) {
    const active = resolveActiveEngines(ctx);
    const target = active.find((a) => a.commandId === commandId);
    if (!target) {
      ctx.showToast("搜索引擎命令已停用", true);
      return;
    }
    const trimmedArg = arg.trim();
    if (trimmedArg) {
      const url = buildSearchUrl(target.engine, trimmedArg);
      await ctx.hideLauncher();
      try {
        await ctx.invokeNative("open_url", { url });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.log("error", `打开网页失败：${msg}`);
        ctx.showToast(`打开网页失败：${msg}`, true);
      }
      return;
    }
    await ctx.showLauncher();
    ctx.prefillQuery(`${target.engine.prefix} `);
  },
};
