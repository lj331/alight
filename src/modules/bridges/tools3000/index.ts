import type {
  LauncherModule,
  ModuleContext,
  ResultRowModel,
} from "../../../core/types";
import {
  createBridgeBinaryPathField,
  FILE_SEARCH_ENGINE_FIELD,
} from "../../sharedSettings";

export interface DocSnippet {
  lineNumber?: number;
  lineContent?: string;
}

export interface DocHit {
  path: string;
  name: string;
  snippet: string;
  hitCount: number;
}

export interface FileHit {
  path: string;
  name: string;
  isDirectory: boolean;
  size: number;
}

export interface ParsedTodoQuickInput {
  title: string;
  important: boolean;
  due?: string;
}

let isAddingTodo = false;

function fileNameFromPath(p: string): string {
  const normalized = p.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

function parentDirFromPath(p: string): string {
  const idx = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  return idx > 0 ? p.slice(0, idx) : p;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function parseTodoQuickInput(raw: string): ParsedTodoQuickInput {
  let rest = raw.trim();
  let important = false;
  let due: string | undefined;

  // Match inline @today / @tomorrow / @+Nd / @YYYY-MM-DD
  rest = rest.replace(
    /(?:^|\s)@(today|tomorrow|\+\d+d|\d{4}-\d{2}-\d{2})(?=\s|$)/gi,
    (_m, token: string) => {
      due = token.toLowerCase();
      return " ";
    }
  );

  rest = rest.trim();
  if (rest.endsWith("!") || rest.endsWith("！")) {
    important = true;
    rest = rest.slice(0, -1).trim();
  } else if (rest.endsWith("*")) {
    important = true;
    rest = rest.slice(0, -1).trim();
  }

  return {
    title: rest.replace(/\s{2,}/g, " ").trim(),
    important,
    due,
  };
}

export function extractDocHits(raw: unknown): DocHit[] {
  if (!raw) return [];
  const obj =
    typeof raw === "object" && raw !== null
      ? (raw as Record<string, unknown>)
      : null;

  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(obj?.results)
    ? obj.results
    : Array.isArray(obj?.matches)
    ? obj.matches
    : Array.isArray(obj?.items)
    ? obj.items
    : [];

  const hits: DocHit[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    const path =
      typeof rec.path === "string"
        ? rec.path
        : typeof rec.file === "string"
        ? rec.file
        : typeof rec.filePath === "string"
        ? rec.filePath
        : "";
    if (!path) continue;
    const name =
      typeof rec.name === "string" && rec.name.trim()
        ? rec.name
        : typeof rec.title === "string" && rec.title.trim()
        ? rec.title
        : fileNameFromPath(path);

    let snippet = "";
    let hitCount = 0;
    if (Array.isArray(rec.snippets) && rec.snippets.length > 0) {
      hitCount = rec.snippets.length;
      const first = rec.snippets[0] as DocSnippet | string;
      if (typeof first === "string") {
        snippet = first.trim();
      } else if (first && typeof first === "object") {
        const lineContent =
          typeof first.lineContent === "string" ? first.lineContent.trim() : "";
        const lineNo =
          typeof first.lineNumber === "number" ? first.lineNumber : undefined;
        snippet = lineNo !== undefined ? `L${lineNo}: ${lineContent}` : lineContent;
      }
    } else if (typeof rec.snippet === "string") {
      snippet = rec.snippet;
    } else if (typeof rec.preview === "string") {
      snippet = rec.preview;
    } else if (typeof rec.content === "string") {
      snippet = rec.content;
    } else if (typeof rec.line === "string") {
      snippet = rec.line;
    }

    const parent = parentDirFromPath(path);
    const displaySnippet = snippet
      ? `${snippet}  ·  ${parent}`
      : parent || path;

    hits.push({
      path,
      name,
      snippet: displaySnippet,
      hitCount: hitCount > 0 ? hitCount : 1,
    });
  }
  return hits;
}

export function extractFileHits(raw: unknown): FileHit[] {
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
    : [];

  const hits: FileHit[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    const path =
      typeof rec.path === "string"
        ? rec.path
        : typeof rec.fullPath === "string"
        ? rec.fullPath
        : "";
    if (!path) continue;
    const name =
      typeof rec.name === "string" && rec.name.trim()
        ? rec.name
        : fileNameFromPath(path);
    const isDirectory = rec.isDirectory === true;
    const size = typeof rec.size === "number" ? rec.size : 0;
    hits.push({ path, name, isDirectory, size });
  }
  return hits;
}

function getFileSearchEngine(ctx: ModuleContext): "tools3000" | "arke" {
  const val = ctx.settings.modules["bridge-tools3000"]?.config?.fileSearchEngine;
  return val === "arke" ? "arke" : "tools3000";
}

function getAliases(ctx: ModuleContext) {
  const searchAlias = ctx
    .getCommandAlias("bridge-tools3000.search", "f")
    .trim()
    .toLowerCase();
  const arkeEnabled = ctx.settings.modules["bridge-arke"]?.enabled ?? true;
  const arkeSearchEnabled =
    arkeEnabled &&
    (ctx.settings.commands["bridge-arke.search"]?.enabled ?? true);
  const arkeSearchAlias = (
    ctx.settings.commands["bridge-arke.search"]?.alias ?? "f"
  )
    .trim()
    .toLowerCase();

  // Single-source arbitration when both modules share the same search alias
  const collidesWithArke =
    Boolean(searchAlias) && arkeSearchEnabled && arkeSearchAlias === searchAlias;
  const yieldsToArke = collidesWithArke && getFileSearchEngine(ctx) === "arke";

  return {
    searchEnabled:
      ctx.isCommandEnabled("bridge-tools3000.search") && !yieldsToArke,
    searchAlias,
    todoEnabled: ctx.isCommandEnabled("bridge-tools3000.todo"),
    todoAlias: ctx
      .getCommandAlias("bridge-tools3000.todo", "todo")
      .trim()
      .toLowerCase(),
    docEnabled: ctx.isCommandEnabled("bridge-tools3000.content"),
    docAlias: ctx
      .getCommandAlias("bridge-tools3000.content", "doc")
      .trim()
      .toLowerCase(),
  };
}

export const tools3000BridgeModule: LauncherModule = {
  manifest: {
    id: "bridge-tools3000",
    name: "Tools3000",
    description:
      "连接 Tools3000 快速搜索全盘文件、管理待办与检索文档内容",
    group: "bridge",
    icon: "bridge-tools3000",
    accent: "#fb923c",
    defaultEnabled: true,
    commands: [
      {
        id: "bridge-tools3000.search",
        title: "Tools3000 全盘文件搜索",
        subtitle: "支持 ext:/folder:/size:/dm:/regex: 与中文拼音，回车打开 / Ctrl+Enter 用 Arke 定位",
        icon: "cmd-search",
        defaultEnabled: true,
        defaultAlias: "f",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "bridge-tools3000.todo",
        title: "Tools3000 待办",
        subtitle: "支持多视图管理、星标重要事项、截止日期、子步骤与快速添加",
        icon: "cmd-todo",
        defaultEnabled: true,
        defaultAlias: "todo",
        hotkeyScope: "global",
        defaultHotkey: "",
        opensSubView: true,
      },
      {
        id: "bridge-tools3000.content",
        title: "Tools3000 文档全文搜索",
        subtitle: "检索本地文档正文关键词并展示命中行号与片段",
        icon: "cmd-doc",
        defaultEnabled: true,
        defaultAlias: "doc",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
    ],
    settingsSchema: [
      FILE_SEARCH_ENGINE_FIELD,
      createBridgeBinaryPathField("Tools3000"),
    ],
  },

  queryItemsSync(query, ctx) {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const trimmedLower = trimmed.toLowerCase();
    const trimmedStart = query.trimStart();
    const lower = trimmedStart.toLowerCase();
    const {
      searchEnabled,
      searchAlias,
      todoEnabled,
      todoAlias,
      docEnabled,
      docAlias,
    } = getAliases(ctx);
    const bridgeIcon = ctx.getBridgeIcon("bridge-tools3000");
    const rows: ResultRowModel[] = [];

    if (searchEnabled && searchAlias && trimmedLower === searchAlias) {
      rows.push({
        id: "tools3000:search:hint",
        moduleId: "bridge-tools3000",
        commandId: "bridge-tools3000.search",
        title: "Tools3000 全盘文件搜索 · 输入关键词",
        subtitle: "支持 ext: / folder: / size: / dm: / regex: / 拼音（Ctrl+Enter 在 Arke 中定位）",
        score: 1185,
        icon: "cmd-search",
        iconDataUrl: bridgeIcon,
        tagText: "文件",
        hotkey: ctx.getHotkey("bridge-tools3000.search") || undefined,
        primaryActionLabel: "补全前缀",
        onPrimaryAction: () => {
          ctx.prefillQuery(`${searchAlias} `);
        },
      });
    }

    if (todoEnabled && todoAlias) {
      if (trimmedLower === todoAlias) {
        rows.push({
          id: "tools3000:todo:open",
          moduleId: "bridge-tools3000",
          commandId: "bridge-tools3000.todo",
          title: "打开 Tools3000 待办",
          subtitle: "支持多视图切换、子步骤与截止日期（输入 todo 事项 ! @tomorrow 快速添加）",
          score: 1180,
          icon: "cmd-todo",
          iconDataUrl: bridgeIcon,
          tagText: "待办",
          hotkey: ctx.getHotkey("bridge-tools3000.todo") || undefined,
          primaryActionLabel: "打开",
          onPrimaryAction: () => {
            ctx.openSubView({
              view: "tools3000-todo",
              title: "Tools3000 待办",
            });
          },
        });
      } else if (lower.startsWith(`${todoAlias} `)) {
        const rawTodo = trimmedStart.slice(todoAlias.length + 1).trim();
        const parsed = parseTodoQuickInput(rawTodo);
        if (parsed.title) {
          const tags: string[] = ["我的一天"];
          if (parsed.important) tags.push("重要");
          if (parsed.due) tags.push(`截止 ${parsed.due}`);
          rows.push({
            id: `tools3000:todo:add:${rawTodo}`,
            moduleId: "bridge-tools3000",
            commandId: "bridge-tools3000.todo",
            title: `新建待办：「${parsed.title}」`,
            subtitle: `${tags.join(" · ")}（末尾加 ! 标为重要，@today/@tomorrow/@+3d 设截止日）`,
            score: 1190,
            icon: "cmd-add",
            iconDataUrl: bridgeIcon,
            tagText: parsed.important ? "重要待办" : "新建待办",
            primaryActionLabel: "添加",
            onPrimaryAction: async () => {
              if (isAddingTodo) return;
              isAddingTodo = true;
              const args = ["add", parsed.title, "--my-day"];
              if (parsed.important) args.push("--important");
              if (parsed.due) args.push("--due", parsed.due);
              ctx.prefillQuery("");
              try {
                await ctx.invokeNative("tools3000_todo", { args });
                ctx.showToast(`已新建待办：${parsed.title}`);
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                ctx.showToast(`添加待办失败：${msg}`, true);
              } finally {
                isAddingTodo = false;
              }
            },
          });
        }
      }
    }

    if (docEnabled && docAlias && trimmedLower === docAlias) {
      rows.push({
        id: "tools3000:doc:hint",
        moduleId: "bridge-tools3000",
        commandId: "bridge-tools3000.content",
        title: "Tools3000 文档全文搜索 · 输入关键词",
        subtitle: `继续输入「${docAlias} 关键词」检索本地文档正文与行号片段`,
        score: 1170,
        icon: "cmd-doc",
        iconDataUrl: bridgeIcon,
        tagText: "文档",
        hotkey: ctx.getHotkey("bridge-tools3000.content") || undefined,
        primaryActionLabel: "补全前缀",
        onPrimaryAction: () => {
          ctx.prefillQuery(`${docAlias} `);
        },
      });
    }

    return rows;
  },

  canRunAsync(query, ctx) {
    const trimmed = query.trimStart();
    if (!trimmed) return false;
    const lower = trimmed.toLowerCase();
    const { searchEnabled, searchAlias, docEnabled, docAlias } = getAliases(ctx);
    const matchSearch =
      searchEnabled &&
      Boolean(searchAlias) &&
      lower.startsWith(`${searchAlias} `) &&
      trimmed.slice(searchAlias.length + 1).trim().length > 0;
    const matchDoc =
      docEnabled &&
      Boolean(docAlias) &&
      lower.startsWith(`${docAlias} `) &&
      trimmed.slice(docAlias.length + 1).trim().length > 0;
    return matchSearch || matchDoc;
  },

  async queryItemsAsync(query, signal, ctx) {
    const trimmed = query.trimStart();
    const lower = trimmed.toLowerCase();
    const { searchEnabled, searchAlias, docEnabled, docAlias } = getAliases(ctx);
    const bridgeIcon = ctx.getBridgeIcon("bridge-tools3000");

    if (searchEnabled && searchAlias && lower.startsWith(`${searchAlias} `)) {
      const kw = trimmed.slice(searchAlias.length + 1).trim();
      if (!kw) return [];

      let raw: unknown;
      try {
        raw = await ctx.invokeNative<unknown>("tools3000_file_search", {
          query: kw,
          limit: 25,
          both: false,
        });
      } catch (err) {
        if (signal.aborted) return [];
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("__cancelled__")) return [];
        return [
          {
            id: "tools3000:error:search",
            moduleId: "bridge-tools3000",
            commandId: "bridge-tools3000.search",
            title: `Tools3000 文件搜索失败：${msg}`,
            subtitle: "请确认已安装 Tools3000 并在其设置中开启命令行接口；按 Enter 重试",
            score: 1000,
            icon: "cmd-warning",
            iconDataUrl: bridgeIcon,
            tagText: "提示",
            primaryActionLabel: "重试",
            shiftActionLabel: "复制错误",
            onPrimaryAction: () => {
              ctx.retryAsync();
            },
            onShiftAction: async () => {
              await ctx.copyAndHide(msg, "已复制错误信息");
            },
          },
        ];
      }
      if (signal.aborted) return [];

      const hits = extractFileHits(raw);
      return hits.map((hit, idx): ResultRowModel => {
        const sizeLabel = hit.isDirectory ? "" : formatBytes(hit.size);
        const parent = parentDirFromPath(hit.path);
        const sub = sizeLabel ? `${parent}  ·  ${sizeLabel}` : parent;
        return {
          id: `tools3000:file:${hit.path}:${idx}`,
          moduleId: "bridge-tools3000",
          commandId: "bridge-tools3000.search",
          title: hit.name,
          subtitle: sub,
          score: 1000 - idx,
          icon: hit.isDirectory ? "cmd-folder" : "cmd-file",
          iconDataUrl: bridgeIcon,
          tagText: hit.isDirectory ? "目录" : "文件",
          primaryActionLabel: "打开",
          secondaryActionLabel: "Arke 定位",
          shiftActionLabel:
            ctx.settings.modules["bridge-mi-hyperconnect"]?.enabled === true
              ? "小米发送"
              : "复制路径",
          onPrimaryAction: async () => {
            await ctx.hideLauncher();
            try {
              if (hit.isDirectory) {
                await ctx.invokeNative("open_in_arke_or_explorer", {
                  path: hit.path,
                  selectFile: false,
                });
              } else {
                await ctx.invokeNative("launch_app", { path: hit.path });
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              ctx.log("error", `打开目标失败：${msg}`);
              ctx.showToast(`打开目标失败：${msg}`, true);
            }
          },
          onSecondaryAction: async () => {
            await ctx.hideLauncher();
            try {
              await ctx.invokeNative("open_in_arke_or_explorer", {
                path: hit.path,
                selectFile: !hit.isDirectory,
              });
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              ctx.log("error", `在 Arke 中定位失败：${msg}`);
              ctx.showToast(`定位失败：${msg}`, true);
            }
          },
          onShiftAction:
            ctx.settings.modules["bridge-mi-hyperconnect"]?.enabled === true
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
        };
      });
    }

    if (!docEnabled || !docAlias || !lower.startsWith(`${docAlias} `)) {
      return [];
    }
    const kw = trimmed.slice(docAlias.length + 1).trim();
    if (!kw) return [];

    let raw: unknown;
    try {
      raw = await ctx.invokeNative<unknown>("tools3000_content_search", {
        query: kw,
        limit: 10,
      });
    } catch (err) {
      if (signal.aborted) return [];
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("__cancelled__")) return [];
      return [
        {
          id: "tools3000:error:doc",
          moduleId: "bridge-tools3000",
          commandId: "bridge-tools3000.content",
          title: `Tools3000 文档搜索失败：${msg}`,
          subtitle: "请确认已安装 Tools3000 且本地文档索引已就绪；按 Enter 重试",
          score: 1000,
          icon: "cmd-warning",
          iconDataUrl: bridgeIcon,
          tagText: "提示",
          primaryActionLabel: "重试",
          shiftActionLabel: "复制错误",
          onPrimaryAction: () => {
            ctx.retryAsync();
          },
          onShiftAction: async () => {
            await ctx.copyAndHide(msg, "已复制错误信息");
          },
        },
      ];
    }
    if (signal.aborted) return [];

    const hits = extractDocHits(raw);
    return hits.map(
      (hit, idx): ResultRowModel => ({
        id: `tools3000:doc:${hit.path}:${idx}`,
        moduleId: "bridge-tools3000",
        commandId: "bridge-tools3000.content",
        title: hit.name,
        subtitle: hit.snippet,
        score: 1000 - idx,
        icon: "cmd-doc",
        iconDataUrl: bridgeIcon,
        tagText: "文档",
        primaryActionLabel: "打开",
        secondaryActionLabel: "Arke 定位",
        shiftActionLabel: "复制路径",
        onPrimaryAction: async () => {
          await ctx.hideLauncher();
          try {
            await ctx.invokeNative("launch_app", { path: hit.path });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            ctx.log("error", `打开文件失败：${msg}`);
            ctx.showToast(`打开文件失败：${msg}`, true);
          }
        },
        onSecondaryAction: async () => {
          await ctx.hideLauncher();
          try {
            await ctx.invokeNative("open_in_arke_or_explorer", {
              path: hit.path,
              selectFile: true,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            ctx.log("error", `打开所在目录失败：${msg}`);
            ctx.showToast(`打开所在目录失败：${msg}`, true);
          }
        },
        onShiftAction: async () => {
          await ctx.copyAndHide(hit.path, "已复制文件路径");
        },
      })
    );
  },

  async executeCommand(commandId, arg, ctx) {
    const { searchAlias, docAlias } = getAliases(ctx);
    if (commandId === "bridge-tools3000.search") {
      await ctx.showLauncher();
      ctx.prefillQuery(
        arg.trim() ? `${searchAlias} ${arg.trim()}` : `${searchAlias} `
      );
      return;
    }

    if (commandId === "bridge-tools3000.todo") {
      const trimmed = arg.trim();
      if (trimmed) {
        const parsed = parseTodoQuickInput(trimmed);
        if (parsed.title) {
          try {
            const args = ["add", parsed.title, "--my-day"];
            if (parsed.important) args.push("--important");
            if (parsed.due) args.push("--due", parsed.due);
            await ctx.invokeNative("tools3000_todo", { args });
            ctx.showToast(`已新建待办：${parsed.title}`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            ctx.showToast(`添加待办失败：${msg}`, true);
          }
          return;
        }
      }
      await ctx.showLauncher();
      ctx.openSubView({
        view: "tools3000-todo",
        title: "Tools3000 待办",
      });
      return;
    }

    if (commandId === "bridge-tools3000.content") {
      await ctx.showLauncher();
      ctx.prefillQuery(arg.trim() ? `${docAlias} ${arg.trim()}` : `${docAlias} `);
    }
  },
};
