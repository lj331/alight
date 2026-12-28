import type {
  LauncherModule,
  ModuleContext,
  ResultRowModel,
} from "../../../core/types";
import { createBridgeBinaryPathField } from "../../sharedSettings";

interface ParsedArkeHit {
  path: string;
  name: string;
  subtitle?: string;
}

function fileNameFromPath(p: string): string {
  const normalized = p.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

function extractArkeSearchHits(raw: unknown): ParsedArkeHit[] {
  if (!raw) return [];
  const obj =
    typeof raw === "object" && raw !== null
      ? (raw as Record<string, unknown>)
      : null;

  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(obj?.results)
    ? obj.results
    : Array.isArray(obj?.items)
    ? obj.items
    : Array.isArray(obj?.entries)
    ? obj.entries
    : Array.isArray(obj?.files)
    ? obj.files
    : [];

  const hits: ParsedArkeHit[] = [];
  for (const item of list) {
    if (typeof item === "string" && item.trim()) {
      hits.push({ path: item, name: fileNameFromPath(item) });
      continue;
    }
    if (typeof item === "object" && item !== null) {
      const rec = item as Record<string, unknown>;
      const p =
        typeof rec.path === "string"
          ? rec.path
          : typeof rec.fullPath === "string"
          ? rec.fullPath
          : typeof rec.location === "string"
          ? rec.location
          : "";
      if (!p) continue;
      const name =
        typeof rec.name === "string" && rec.name.trim()
          ? rec.name
          : fileNameFromPath(p);
      hits.push({
        path: p,
        name,
        subtitle: typeof rec.dir === "string" ? rec.dir : p,
      });
    }
  }
  return hits;
}

function extractArkeStateFolders(raw: unknown): ParsedArkeHit[] {
  if (!raw || typeof raw !== "object") return [];
  const root = raw as Record<string, unknown>;
  const seen = new Set<string>();
  const hits: ParsedArkeHit[] = [];

  const pushPath = (p: unknown, label?: string) => {
    if (typeof p !== "string" || !p.trim() || seen.has(p)) return;
    seen.add(p);
    hits.push({
      path: p,
      name: fileNameFromPath(p),
      subtitle: label ? `${label} · ${p}` : p,
    });
  };

  const windows = Array.isArray(root.windows) ? root.windows : [];
  for (const win of windows) {
    if (typeof win !== "object" || win === null) continue;
    const tabs = Array.isArray((win as Record<string, unknown>).tabs)
      ? ((win as Record<string, unknown>).tabs as unknown[])
      : [];
    for (const tab of tabs) {
      if (typeof tab !== "object" || tab === null) continue;
      const tabObj = tab as Record<string, unknown>;
      const isActive = tabObj.active === true;
      const panes = Array.isArray(tabObj.panes) ? tabObj.panes : [];
      for (const pane of panes) {
        if (typeof pane !== "object" || pane === null) continue;
        const loc = (pane as Record<string, unknown>).location;
        if (typeof loc === "string") {
          pushPath(loc, isActive ? "当前标签" : "已打开标签");
        } else if (typeof loc === "object" && loc !== null) {
          pushPath(
            (loc as Record<string, unknown>).path,
            isActive ? "当前标签" : "已打开标签"
          );
        }
      }
      if (typeof tabObj.path === "string") {
        pushPath(tabObj.path, isActive ? "当前标签" : "已打开标签");
      }
    }
  }

  // Fallback shapes if Arke returns top-level folders/paths
  for (const key of ["folders", "paths", "items", "tabs"]) {
    const arr = root[key];
    if (!Array.isArray(arr)) continue;
    for (const entry of arr) {
      if (typeof entry === "string") {
        pushPath(entry, "Arke 工作区");
      } else if (typeof entry === "object" && entry !== null) {
        const rec = entry as Record<string, unknown>;
        pushPath(rec.path ?? rec.location, "Arke 工作区");
      }
    }
  }

  return hits;
}

interface ParsedArkeError {
  code?: string;
  message: string;
}

function extractArkeError(raw: unknown): ParsedArkeError | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const err = rec.error;
  if (!err) return null;
  if (typeof err === "string") {
    return { message: err };
  }
  if (typeof err === "object") {
    const errObj = err as Record<string, unknown>;
    const code = typeof errObj.code === "string" ? errObj.code : undefined;
    const message =
      typeof errObj.message === "string"
        ? errObj.message
        : typeof errObj.detail === "string"
        ? errObj.detail
        : "Arke 返回未知错误";
    return { code, message };
  }
  return { message: "Arke 返回未知错误" };
}

function buildArkeErrorRows(
  err: ParsedArkeError,
  ctx: ModuleContext
): ResultRowModel[] {
  const msgLower = err.message.toLowerCase();
  const isIndexOff =
    err.code === "unavailable" ||
    msgLower.includes("computer index") ||
    msgLower.includes("index is off");

  const openArke = async () => {
    await ctx.hideLauncher();
    try {
      await ctx.invokeNative("open_arke_ui");
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      ctx.log("error", `打开 Arke 失败：${m}`);
      ctx.showToast(`打开 Arke 失败：${m}`, true);
    }
  };

  if (isIndexOff) {
    return [
      {
        id: "arke:error:index-off",
        moduleId: "bridge-arke",
        commandId: "bridge-arke.search",
        title: "Arke 全盘计算机索引尚未开启",
        subtitle:
          "按 Enter 打开 Arke，在设置中开启「计算机索引」后即可快速搜索全盘文件",
        score: 1200,
        icon: "cmd-warning",
        iconDataUrl: ctx.getBridgeIcon("bridge-arke"),
        tagText: "需开索引",
        primaryActionLabel: "打开 Arke",
        onPrimaryAction: openArke,
      },
    ];
  }

  return [
    {
      id: "arke:error:generic",
      moduleId: "bridge-arke",
      title: "Arke 检索失败",
      subtitle: err.message,
      score: 1000,
      icon: "cmd-warning",
      iconDataUrl: ctx.getBridgeIcon("bridge-arke"),
      tagText: "出错",
      primaryActionLabel: "打开 Arke",
      onPrimaryAction: openArke,
    },
  ];
}

function getAliases(ctx: ModuleContext) {
  const searchAlias = ctx
    .getCommandAlias("bridge-arke.search", "f")
    .trim()
    .toLowerCase();
  const t3kEnabled = ctx.settings.modules["bridge-tools3000"]?.enabled ?? true;
  const t3kSearchEnabled =
    t3kEnabled &&
    (ctx.settings.commands["bridge-tools3000.search"]?.enabled ?? true);
  const t3kSearchAlias = (
    ctx.settings.commands["bridge-tools3000.search"]?.alias ?? "f"
  )
    .trim()
    .toLowerCase();
  const preferredEngine =
    ctx.settings.modules["bridge-tools3000"]?.config?.fileSearchEngine ===
    "arke"
      ? "arke"
      : "tools3000";
  const collidesWithT3k =
    Boolean(searchAlias) && t3kSearchEnabled && t3kSearchAlias === searchAlias;
  const yieldsToT3k = collidesWithT3k && preferredEngine === "tools3000";

  return {
    searchEnabled: ctx.isCommandEnabled("bridge-arke.search") && !yieldsToT3k,
    searchAlias,
    stateEnabled: ctx.isCommandEnabled("bridge-arke.state"),
    stateAlias: ctx
      .getCommandAlias("bridge-arke.state", "arke")
      .trim()
      .toLowerCase(),
  };
}

export const arkeBridgeModule: LauncherModule = {
  manifest: {
    id: "bridge-arke",
    name: "Arke 文件",
    description: "按需调用 Arke 全盘索引搜文件、查看当前打开目录并直接定位",
    group: "bridge",
    icon: "bridge-arke",
    accent: "#38bdf8",
    defaultEnabled: true,
    commands: [
      {
        id: "bridge-arke.search",
        title: "Arke 搜索全盘文件",
        subtitle: "输入前缀加关键词检索全盘文件，回车在 Arke 中定位",
        icon: "cmd-search",
        defaultEnabled: true,
        defaultAlias: "f",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "bridge-arke.state",
        title: "Arke 当前打开目录",
        subtitle: "列出 Arke 当前已打开的窗口与标签页目录",
        icon: "cmd-folder",
        defaultEnabled: true,
        defaultAlias: "arke",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
    ],
    settingsSchema: [createBridgeBinaryPathField("Arke")],
  },

  queryItemsSync(query, ctx) {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const lower = trimmed.toLowerCase();
    const { searchEnabled, searchAlias } = getAliases(ctx);

    if (searchEnabled && searchAlias && lower === searchAlias) {
      return [
        {
          id: "arke:hint:search",
          moduleId: "bridge-arke",
          commandId: "bridge-arke.search",
          title: `Arke 全盘文件搜索 · 输入关键词`,
          subtitle: `继续输入「${searchAlias} 关键词」检索全盘文件`,
          score: 1180,
          icon: "cmd-search",
          iconDataUrl: ctx.getBridgeIcon("bridge-arke"),
          tagText: "文件",
          hotkey: ctx.getHotkey("bridge-arke.search") || undefined,
          primaryActionLabel: "补全前缀",
          onPrimaryAction: () => {
            ctx.prefillQuery(`${searchAlias} `);
          },
        },
      ];
    }

    return [];
  },

  canRunAsync(query, ctx) {
    const trimmed = query.trimStart();
    if (!trimmed) return false;
    const lower = trimmed.toLowerCase();
    const { searchEnabled, searchAlias, stateEnabled, stateAlias } =
      getAliases(ctx);

    if (
      searchEnabled &&
      searchAlias &&
      lower.startsWith(`${searchAlias} `) &&
      trimmed.slice(searchAlias.length + 1).trim().length > 0
    ) {
      return true;
    }

    if (
      stateEnabled &&
      stateAlias &&
      (lower === stateAlias || lower.startsWith(`${stateAlias} `))
    ) {
      return true;
    }

    return false;
  },

  async queryItemsAsync(query, signal, ctx) {
    const trimmed = query.trimStart();
    const lower = trimmed.toLowerCase();
    const { searchEnabled, searchAlias, stateEnabled, stateAlias } =
      getAliases(ctx);

    if (
      searchEnabled &&
      searchAlias &&
      lower.startsWith(`${searchAlias} `)
    ) {
      const kw = trimmed.slice(searchAlias.length + 1).trim();
      if (!kw) return [];
      let raw: unknown;
      try {
        raw = await ctx.invokeNative<unknown>("arke_api", {
          request: {
            v: 1,
            cmd: "search",
            query: kw,
            limit: 25,
            scope: "computer",
          },
        });
      } catch (err) {
        if (signal.aborted) return [];
        const message = err instanceof Error ? err.message : String(err);
        return buildArkeErrorRows({ message }, ctx);
      }
      if (signal.aborted) return [];

      const arkeError = extractArkeError(raw);
      if (arkeError) {
        return buildArkeErrorRows(arkeError, ctx);
      }

      const bridgeIcon = ctx.getBridgeIcon("bridge-arke");
      const miEnabled =
        ctx.settings.modules["bridge-mi-hyperconnect"]?.enabled === true;
      const hits = extractArkeSearchHits(raw);
      return hits.map(
        (hit, idx): ResultRowModel => ({
          id: `arke:file:${hit.path}`,
          moduleId: "bridge-arke",
          commandId: "bridge-arke.search",
          title: hit.name,
          subtitle: hit.subtitle || hit.path,
          score: 1000 - idx,
          icon: "cmd-file",
          iconDataUrl: bridgeIcon,
          tagText: "文件",
          primaryActionLabel: "定位",
          shiftActionLabel: miEnabled ? "小米发送" : "复制路径",
          onPrimaryAction: async () => {
            await ctx.hideLauncher();
            try {
              await ctx.invokeNative("open_in_arke_or_explorer", {
                path: hit.path,
                selectFile: true,
              });
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              ctx.log("error", `在 Arke 中打开失败：${msg}`);
              ctx.showToast(`在 Arke 中打开失败：${msg}`, true);
            }
          },
          onShiftAction: miEnabled
            ? async () => {
                await ctx.hideLauncher();
                try {
                  const res = await ctx.invokeNative<{
                    ok: boolean;
                    message: string;
                  }>("mi_hyperconnect_send_ui", { paths: [hit.path] });
                  ctx.showHud(res.message, res.ok ? "success" : "warn");
                } catch (err) {
                  const msg = err instanceof Error ? err.message : String(err);
                  ctx.showHud(`发送失败：${msg}`, "warn");
                }
              }
            : async () => {
                await ctx.copyAndHide(hit.path, "已复制文件路径");
              },
        })
      );
    }

    if (
      stateEnabled &&
      stateAlias &&
      (lower === stateAlias || lower.startsWith(`${stateAlias} `))
    ) {
      const filterKw = trimmed.slice(stateAlias.length).trim().toLowerCase();
      let raw: unknown;
      try {
        raw = await ctx.invokeNative<unknown>("arke_api", {
          request: { v: 1, cmd: "state" },
        });
      } catch (err) {
        if (signal.aborted) return [];
        const message = err instanceof Error ? err.message : String(err);
        return buildArkeErrorRows({ message }, ctx);
      }
      if (signal.aborted) return [];

      const arkeError = extractArkeError(raw);
      if (arkeError) {
        return buildArkeErrorRows(arkeError, ctx);
      }

      const bridgeIcon = ctx.getBridgeIcon("bridge-arke");
      let folders = extractArkeStateFolders(raw);
      if (filterKw) {
        folders = folders.filter(
          (f) =>
            f.name.toLowerCase().includes(filterKw) ||
            f.path.toLowerCase().includes(filterKw)
        );
      }

      return folders.map(
        (folder, idx): ResultRowModel => ({
          id: `arke:folder:${folder.path}`,
          moduleId: "bridge-arke",
          commandId: "bridge-arke.state",
          title: folder.name,
          subtitle: folder.subtitle || folder.path,
          score: 1000 - idx,
          icon: "cmd-folder",
          iconDataUrl: bridgeIcon,
          tagText: "目录",
          primaryActionLabel: "打开",
          shiftActionLabel: "复制路径",
          onPrimaryAction: async () => {
            await ctx.hideLauncher();
            try {
              await ctx.invokeNative("open_in_arke_or_explorer", {
                path: folder.path,
                selectFile: false,
              });
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              ctx.log("error", `打开目录失败：${msg}`);
              ctx.showToast(`打开目录失败：${msg}`, true);
            }
          },
          onShiftAction: async () => {
            await ctx.copyAndHide(folder.path, "已复制目录路径");
          },
        })
      );
    }

    return [];
  },

  async executeCommand(commandId, arg, ctx) {
    const { searchAlias, stateAlias } = getAliases(ctx);
    await ctx.showLauncher();
    if (commandId === "bridge-arke.search") {
      ctx.prefillQuery(arg.trim() ? `${searchAlias} ${arg.trim()}` : `${searchAlias} `);
      return;
    }
    if (commandId === "bridge-arke.state") {
      ctx.prefillQuery(arg.trim() ? `${stateAlias} ${arg.trim()}` : stateAlias);
    }
  },
};
