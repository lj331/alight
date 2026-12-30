import type { LauncherModule, ModuleContext, ResultRowModel } from "../../core/types";
import {
  WINDOWS_SETTING_PAGES,
  winsetCommandId,
  type WindowsSettingPage,
} from "../windows-settings/pages";

interface SystemActionDef {
  commandId: string;
  actionKey: "lock" | "sleep" | "trash" | "mute" | "logs";
  title: string;
  subtitle: string;
  icon: string;
  defaultAlias: string;
  keywords: string[];
  confirmMessage?: string;
  hideAfterRun: boolean;
  successToast?: string;
}

const SYSTEM_ACTIONS: SystemActionDef[] = [
  {
    commandId: "mod-system-actions.lock",
    actionKey: "lock",
    title: "锁定屏幕",
    subtitle: "立即锁定电脑屏幕",
    icon: "cmd-lock",
    defaultAlias: "lock",
    keywords: ["锁屏", "suoping", "suodingpingmu", "lock"],
    hideAfterRun: true,
  },
  {
    commandId: "mod-system-actions.sleep",
    actionKey: "sleep",
    title: "睡眠 / 休眠",
    subtitle: "使电脑进入睡眠节能状态",
    icon: "cmd-sleep",
    defaultAlias: "sleep",
    keywords: ["睡眠", "休眠", "shuimian", "xiumian", "sleep"],
    confirmMessage: "确定要让电脑进入睡眠状态吗？",
    hideAfterRun: true,
  },
  {
    commandId: "mod-system-actions.trash",
    actionKey: "trash",
    title: "清空回收站",
    subtitle: "永久删除回收站中的全部文件",
    icon: "cmd-trash",
    defaultAlias: "trash",
    keywords: ["回收站", "清空回收站", "huishouzhan", "trash", "recycle"],
    confirmMessage: "确定要清空回收站吗？此操作不可撤销。",
    hideAfterRun: true,
    successToast: "已清空回收站",
  },
  {
    commandId: "mod-system-actions.mute",
    actionKey: "mute",
    title: "切换系统静音",
    subtitle: "静音或恢复系统主音量",
    icon: "cmd-mute",
    defaultAlias: "mute",
    keywords: ["静音", "jingyin", "mute", "yinliang"],
    hideAfterRun: true,
    successToast: "已切换系统静音状态",
  },
  {
    commandId: "mod-system-actions.logs",
    actionKey: "logs",
    title: "打开日志目录",
    subtitle: "在资源管理器中查看应用运行日志",
    icon: "cmd-logs",
    defaultAlias: "logs",
    keywords: ["日志", "日志目录", "rizhi", "logs", "log"],
    hideAfterRun: true,
  },
];

const SETTINGS_PREFIX_LIST = ["设置：", "设置:", "settings:", "set:"];
const GENERIC_SETTINGS_WORDS = new Set([
  "设置",
  "系统设置",
  "settings",
  "winset",
  "shezhi",
]);
const BLUETOOTH_QUERY_WORDS = new Set([
  "蓝牙",
  "bt",
  "bluetooth",
  "耳机",
  "headset",
  "headphone",
  "earbuds",
  "lanya",
  "erji",
]);

function extractSettingsPrefix(
  raw: string,
  customAlias?: string
): { isPrefix: boolean; rest: string } {
  const trimmed = raw.trimStart();
  const lower = trimmed.toLowerCase();
  for (const prefix of SETTINGS_PREFIX_LIST) {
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

function scorePage(
  page: WindowsSettingPage,
  queryLower: string,
  pageAlias: string
): number {
  if (pageAlias && pageAlias === queryLower) return 1220;
  if (pageAlias && queryLower.length >= 2 && pageAlias.startsWith(queryLower)) return 1020;
  const titleLower = page.title.toLowerCase();
  const exactKw = page.keywords.some((kw) => kw.toLowerCase() === queryLower);
  if (titleLower === queryLower || exactKw) return 1050;
  if (titleLower.startsWith(queryLower)) return 990;
  if (page.keywords.some((kw) => kw.toLowerCase().startsWith(queryLower))) return 950;
  if (titleLower.includes(queryLower)) return 900;
  if (page.keywords.some((kw) => kw.toLowerCase().includes(queryLower))) return 860;
  if (page.subtitle.toLowerCase().includes(queryLower)) return 820;
  return 0;
}

function orderFeaturedFirst(pages: WindowsSettingPage[]): WindowsSettingPage[] {
  const featured: WindowsSettingPage[] = [];
  const rest: WindowsSettingPage[] = [];
  for (const p of pages) {
    if (p.featured) featured.push(p);
    else rest.push(p);
  }
  return [...featured, ...rest];
}

async function openSettingPage(
  page: WindowsSettingPage,
  ctx: ModuleContext
): Promise<void> {
  await ctx.hideLauncher();
  try {
    await ctx.invokeNative("open_ms_settings", { uri: page.uri });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.log("error", `打开系统设置失败（${page.title}）：${msg}`);
    ctx.showHud(`打开设置失败：${msg}`, "warn");
  }
}

function pageToRow(
  page: WindowsSettingPage,
  score: number,
  ctx: ModuleContext
): ResultRowModel {
  const cmdId = winsetCommandId(page.id);
  const hotkey = ctx.getHotkey(cmdId);
  return {
    id: `winset:${page.id}`,
    moduleId: "mod-system-actions",
    commandId: cmdId,
    title: page.title,
    subtitle: page.subtitle,
    score,
    icon: page.isBluetoothPage ? "cmd-bluetooth" : "mod-windows-settings",
    badgeColor: "#60a5fa",
    tagText: "系统设置",
    hotkey: hotkey || undefined,
    primaryActionLabel: "打开",
    shiftActionLabel: "复制地址",
    onPrimaryAction: () => openSettingPage(page, ctx),
    onShiftAction: async () => {
      await ctx.copyAndHide(page.uri, `已复制 ${page.title} 地址`);
    },
  };
}

async function runAction(
  def: SystemActionDef,
  ctx: ModuleContext
): Promise<void> {
  const confirmDanger = ctx.getConfig<boolean>("confirmDanger", true);
  if (def.confirmMessage && confirmDanger !== false) {
    const ok = await ctx.requestConfirm({
      title: def.title,
      message: def.confirmMessage,
      confirmLabel: "确认执行",
      danger: true,
    });
    if (!ok) return;
  }

  if (def.hideAfterRun) {
    await ctx.hideLauncher();
  }
  try {
    await ctx.invokeNative("run_system_action", { actionId: def.actionKey });
    if (def.successToast) {
      ctx.showToast(def.successToast);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.log("error", `执行系统指令失败（${def.actionKey}）：${msg}`);
    ctx.showToast(`执行系统指令失败：${msg}`, true);
  }
}

export const systemActionsModule: LauncherModule = {
  manifest: {
    id: "mod-system-actions",
    name: "系统与设置",
    description: "系统常用指令与 49 个高频 Windows 系统设置直达页，支持逐项自定义别名与快捷键",
    group: "builtin",
    icon: "mod-system-actions",
    accent: "#f59e0b",
    defaultEnabled: true,
    commands: [
      ...SYSTEM_ACTIONS.map((a) => ({
        id: a.commandId,
        title: a.title,
        subtitle: a.subtitle,
        icon: a.icon,
        defaultEnabled: true,
        defaultAlias: a.defaultAlias,
        hotkeyScope: "global" as const,
        defaultHotkey: "",
        confirmMessage: a.confirmMessage,
      })),
      {
        id: "mod-system-actions.settings_open",
        title: "浏览全部系统设置页",
        subtitle: "在搜索框预填「设置：」平铺浏览全部 49 个系统设置页",
        icon: "mod-windows-settings",
        defaultEnabled: true,
        hotkeyScope: "global" as const,
        defaultHotkey: "",
      },
    ],
    settingsSchema: [
      {
        key: "confirmDanger",
        label: "敏感操作前二次确认",
        description: "执行睡眠/休眠或清空回收站前弹出确认提示",
        type: "toggle",
        defaultValue: true,
      },
    ],
  },

  queryItemsSync(query, ctx) {
    const q = query.trim().toLowerCase();
    if (!q) return [];

    const rows: ResultRowModel[] = [];

    // 1. System actions
    for (const def of SYSTEM_ACTIONS) {
      if (!ctx.isCommandEnabled(def.commandId)) continue;
      const alias = ctx
        .getCommandAlias(def.commandId, def.defaultAlias)
        .trim()
        .toLowerCase();
      const titleLower = def.title.toLowerCase();

      let score = 0;
      if (alias && alias === q) {
        score = 1150;
      } else if (alias && alias.startsWith(q)) {
        score = 920;
      } else if (titleLower.includes(q)) {
        score = titleLower.startsWith(q) ? 880 : 720;
      } else if (def.keywords.some((kw) => kw.startsWith(q))) {
        score = 800;
      } else if (def.keywords.some((kw) => kw.includes(q))) {
        score = 640;
      }

      if (score === 0) continue;
      const hotkey = ctx.getHotkey(def.commandId);

      rows.push({
        id: def.commandId,
        moduleId: "mod-system-actions",
        commandId: def.commandId,
        title: def.title,
        subtitle: def.subtitle,
        score,
        icon: def.icon,
        tagText: "系统指令",
        hotkey: hotkey || undefined,
        primaryActionLabel: "执行",
        onPrimaryAction: () => runAction(def, ctx),
      });
    }

    // 2. Windows Settings (49 built-in ms-settings: pages)
    if (ctx.isCommandEnabled("mod-system-actions.settings_open")) {
      const enabledPages = WINDOWS_SETTING_PAGES.filter((page) =>
        ctx.isCommandEnabled(winsetCommandId(page.id))
      );
      const customPrefixAlias = ctx
        .getCommandAlias("mod-system-actions.settings_open")
        .trim()
        .toLowerCase();
      const { isPrefix, rest } = extractSettingsPrefix(
        query,
        customPrefixAlias || undefined
      );
      const qLower = rest.toLowerCase();

      if (isPrefix) {
        if (!qLower) {
          const ordered = orderFeaturedFirst(enabledPages);
          ordered.forEach((page, idx) => {
            rows.push(pageToRow(page, 1240 - idx, ctx));
          });
        } else {
          const matched = enabledPages
            .map((page) => {
              const pageAlias = ctx
                .getCommandAlias(winsetCommandId(page.id))
                .trim()
                .toLowerCase();
              return { page, score: scorePage(page, qLower, pageAlias) };
            })
            .filter((entry) => entry.score > 0)
            .sort((a, b) => b.score - a.score);
          matched.forEach((entry, idx) => {
            rows.push(
              pageToRow(
                entry.page,
                1240 - Math.min(idx, 60) + (entry.score >= 1000 ? 40 : 0),
                ctx
              )
            );
          });
        }
      } else if (qLower) {
        // Check exact per-page custom alias match first (even 1-2 chars)
        const exactAliasMatches = enabledPages.filter((page) => {
          const pageAlias = ctx
            .getCommandAlias(winsetCommandId(page.id))
            .trim()
            .toLowerCase();
          return Boolean(pageAlias) && pageAlias === qLower;
        });

        if (exactAliasMatches.length > 0 && !GENERIC_SETTINGS_WORDS.has(qLower)) {
          exactAliasMatches.forEach((page, idx) => {
            rows.push(pageToRow(page, 1220 - idx, ctx));
          });
        } else if (GENERIC_SETTINGS_WORDS.has(qLower)) {
          const ordered = orderFeaturedFirst(enabledPages);
          if (ordered.length > 0) {
            const primary = pageToRow(ordered[0], 1080, ctx);
            if (ordered.length >= 2) {
              primary.children = ordered
                .slice(1)
                .map((page, idx) => pageToRow(page, 1070 - idx, ctx));
            }
            rows.push(primary);
          }
        } else if (qLower.length >= 2) {
          const btModuleEnabled =
            ctx.settings.modules["mod-bluetooth"]?.enabled !== false;
          const isBtWord = BLUETOOTH_QUERY_WORDS.has(qLower);

          const matched = enabledPages
            .map((page) => {
              const pageAlias = ctx
                .getCommandAlias(winsetCommandId(page.id))
                .trim()
                .toLowerCase();
              let s = scorePage(page, qLower, pageAlias);
              if (s > 0 && page.isBluetoothPage && isBtWord && btModuleEnabled) {
                s = 860;
              }
              return { page, score: s };
            })
            .filter((entry) => entry.score > 0)
            .sort((a, b) => b.score - a.score);

          if (matched.length > 0) {
            const primary = pageToRow(matched[0].page, matched[0].score, ctx);
            if (matched.length >= 2) {
              primary.children = matched
                .slice(1)
                .map((entry) => pageToRow(entry.page, entry.score, ctx));
            }
            rows.push(primary);
          }
        }
      }
    }

    return rows;
  },

  async executeCommand(commandId, _arg, ctx) {
    if (commandId === "mod-system-actions.settings_open") {
      await ctx.showLauncher();
      ctx.prefillQuery("设置：");
      return;
    }
    if (commandId.startsWith("mod-system-actions.winset_")) {
      const pageId = commandId.slice("mod-system-actions.winset_".length);
      const page = WINDOWS_SETTING_PAGES.find((p) => p.id === pageId);
      if (page) {
        await openSettingPage(page, ctx);
      }
      return;
    }
    const def = SYSTEM_ACTIONS.find((a) => a.commandId === commandId);
    if (!def) return;
    await runAction(def, ctx);
  },
};
